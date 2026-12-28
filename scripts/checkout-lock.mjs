/* global process, console */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const heldLocks = "CAKE_CHECKOUT_LOCKS";
const busy = 5;
/** A collected database handle would drop its lock. */
const open = new Set();

/**
 * Waits until no other process of this checkout holds the lock, then takes it. Any number of
 * `shared` holders go together. Returns the release. The operating system releases the lock of a
 * process that dies. A child of the holder counts as holding it too.
 */
export async function lockCheckout(name, { shared = false, cwd = process.cwd() } = {}) {
  const git = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd, encoding: "utf8" });
  // An exported copy without Git belongs to the one run that made it.
  if (git.status !== 0) return () => {};
  const path = join(git.stdout.trim(), `cake-${name}-lock.sqlite`);
  const held = process.env[heldLocks];
  const inherited = held?.split("\n") ?? [];
  if (inherited.includes(path)) return () => {};
  const db = new DatabaseSync(path, { timeout: 0 });
  for (let waiting = false; ; waiting = true) {
    try {
      db.exec(shared ? "BEGIN; SELECT * FROM sqlite_master" : "BEGIN EXCLUSIVE");
      break;
    } catch (error) {
      if (error.errcode !== busy) {
        db.close();
        throw error;
      }
      if (db.isTransaction) db.exec("ROLLBACK");
      if (!waiting)
        console.error(
          `[cake:validation] waiting: another command uses this checkout's ${name}; Ctrl-C cancels`,
        );
      await delay(250);
    }
  }
  open.add(db);
  process.env[heldLocks] = [...inherited, path].join("\n");
  return () => {
    open.delete(db);
    db.close();
    if (held === undefined) delete process.env[heldLocks];
    else process.env[heldLocks] = held;
  };
}
