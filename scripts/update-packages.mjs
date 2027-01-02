/* global console */
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { holdChecks, runInherited } from "./validation-queue.mjs";

const WAIT_MINUTES = 60;
/** What decides which packages pnpm installs. */
const inputs = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "patches"];

const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
};
/** pnpm keeps a copy of the lockfile that it installed last. */
const isCurrent = (root) =>
  read(join(root, "pnpm-lock.yaml")) === read(join(root, "node_modules/.pnpm/lock.yaml"));

/**
 * Installs the packages of the main checkout if its lockfile changed since the last time. Linked
 * worktrees use the same ones, so it waits for their checks and keeps new ones waiting meanwhile.
 * Cake runs this after each merge (project setting `afterMergeCommand`). Returns whether it installed.
 */
export async function updatePackages({
  root = process.cwd(),
  waitMinutes = WAIT_MINUTES,
  ...queues
} = {}) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  if (lstatSync(join(root, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${root} uses the packages of another checkout. Run this there.`);
  if (isCurrent(root)) {
    console.log("The packages are up to date.");
    return false;
  }
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  const release = await holdChecks({
    ...queues,
    deadline: Date.now() + waitMinutes * 60_000,
    onWait: (running) => console.log(`Waiting for ${running} running check(s) to end.`),
  });
  try {
    // All of this can have changed during the wait. Only merged work may run code from packages.
    const now = git("rev-parse", "--abbrev-ref", "HEAD");
    if (now !== branch) throw new Error(`${root} changed from ${branch} to ${now} meanwhile.`);
    const local = git("status", "--porcelain", "--", ...inputs);
    if (local) throw new Error(`Nothing was installed, because of uncommitted changes:\n${local}`);
    if (isCurrent(root)) return false;
    // With CI set, pnpm deletes and rebuilds the whole folder without asking. Otherwise it stops.
    const { CI: _, ...env } = process.env;
    const code = await runInherited("pnpm", ["install", "--frozen-lockfile"], { cwd: root, env });
    if (code !== 0) throw new Error(`pnpm install failed with exit code ${code}.`);
    if (!isCurrent(root))
      throw new Error("pnpm install passed, but the installed lockfile is not pnpm-lock.yaml.");
    console.log("The packages are updated.");
    return true;
  } finally {
    release();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    // Screenshots share one registry on this computer, and a test must not stop real ones.
    const capturePath = process.env.CAKE_TEST_CAPTURE_QUEUE;
    await updatePackages(capturePath ? { capturePath } : {});
  } catch (error) {
    console.error(`[cake:packages] ${error.message}`);
    process.exitCode = 1;
  }
}
