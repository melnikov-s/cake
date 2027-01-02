/* global process, console, setTimeout */
import { fork, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { constants, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { nameElectron } from "./name-electron.mjs";
import {
  cleanupGroup,
  groupAlive,
  hasAncestor,
  identity,
  mergeCheckProcess,
  sameIdentity,
} from "./electron-process-cleanup.mjs";

const modulePath = fileURLToPath(import.meta.url);
const marker = "CAKE_ELECTRON_RUN_PARENT";
/** Applications open at once on this computer, over all runs: a run holds one slot per worker. */
export const electronCapacity = 6;
/** Places of the main validation lane. */
export const validationCapacity = 8;
/**
 * How many of those places whole suites, builds and Electron runs can take, together with merge
 * checks. Three peak at 7 to 9 GB; eight would bring a 16 GB Mac to a memory warning.
 */
export const heavyCapacity = 3;
/** The renderer's `relayFile` in electron.vite.config.ts. */
const inspectorRecord = ".r-state-tree-inspector.json";

// Deliberately independent of cwd, CAKE_HOME, HOME and TMPDIR. Worktrees and
// isolated test profiles must compete for the same desktop user's host resource.
export function electronQueuePath() {
  if (process.platform === "win32")
    throw new Error("The Electron run queue currently requires macOS or Linux.");
  return join("/tmp", `cake-electron-runs-${process.getuid()}.sqlite`);
}

/** Where screenshots are recorded, for supervision and cleanup only. They never wait for a slot. */
export function electronCapturePath() {
  return electronQueuePath().replace(/\.sqlite$/, ".captures.sqlite");
}

function ownerAlive(row) {
  try {
    process.kill(row.owner, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code !== "EPERM") throw error;
  }
  const current = identity(row.owner);
  // An unsuccessful process probe is not evidence that a live owner is stale.
  return !current || sameIdentity(current, row.identity);
}

// Nested Electron supervisors detach their application groups. Register those
// groups with an enclosing validation admission BEFORE allowing any work, so a
// canceled/crashed validator cannot release its lane ahead of Electron cleanup.
function registerValidationGroup(request, pid) {
  let parent;
  try {
    parent = JSON.parse(request.env.CAKE_VALIDATION_RUN ?? "null");
  } catch {
    return;
  }
  if (!parent || parent.path === request.path) return;
  if (!hasAncestor(parent.owner)) throw new Error("Enclosing validation admission has exited.");
  const db = new DatabaseSync(parent.path, { timeout: 5_000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    const row = db
      .prepare(`SELECT requests.id FROM requests JOIN admissions
      ON requests.id = request_id WHERE group_id = ?`)
      .get(parent.owner);
    if (!row) throw new Error("Enclosing validation admission has ended.");
    db.prepare("INSERT OR IGNORE INTO electron_groups(request_id, pid) VALUES (?, ?)").run(
      row.id,
      pid,
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return () => {
    const registry = new DatabaseSync(parent.path, { timeout: 5_000 });
    try {
      registry.prepare("DELETE FROM electron_groups WHERE pid = ?").run(pid);
    } finally {
      registry.close();
    }
  };
}

function database(
  path,
  validation = false,
  capacity = validation ? validationCapacity : electronCapacity,
) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5_000 });
  db.exec(`CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner INTEGER NOT NULL,
    identity TEXT NOT NULL,
    group_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS electron_groups (
    request_id INTEGER NOT NULL,
    pid INTEGER PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS admissions (
    request_id INTEGER PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS request_slots (
    request_id INTEGER PRIMARY KEY,
    slots INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS queue_control (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    capacity INTEGER NOT NULL CHECK (capacity > 0)
  )`);
  // First use only: a stored capacity is live host state and always wins.
  db.prepare("INSERT OR IGNORE INTO queue_control(id, capacity) VALUES (1, ?)").run(capacity);
  if (validation)
    db.exec(`CREATE TABLE IF NOT EXISTS validation_waiting (
      request_id INTEGER PRIMARY KEY,
      sort_key INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS validation_maintenance (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      next_probe INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO validation_maintenance VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS merge_checks (
      request_id INTEGER PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS heavy_requests (
      request_id INTEGER PRIMARY KEY
    )`);
  return db;
}

function pruneStaleRequests(db) {
  for (const row of db.prepare("SELECT * FROM requests ORDER BY id").all()) {
    const groups = db.prepare("SELECT pid FROM electron_groups WHERE request_id = ?").all(row.id);
    // Keep a crashed owner's slot until every recorded group has exited.
    if (
      !ownerAlive(row) &&
      !groupAlive(row.group_id) &&
      groups.every((group) => !groupAlive(group.pid))
    ) {
      // At once, or a waiter that restores its ticket in between could lose its admission.
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM electron_groups WHERE request_id = ?").run(row.id);
        db.prepare("DELETE FROM requests WHERE id = ?").run(row.id);
        db.prepare("DELETE FROM admissions WHERE request_id = ?").run(row.id);
        db.prepare("DELETE FROM request_slots WHERE request_id = ?").run(row.id);
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'validation_waiting'").get()) {
          db.prepare("DELETE FROM validation_waiting WHERE request_id = ?").run(row.id);
          db.prepare("DELETE FROM heavy_requests WHERE request_id = ?").run(row.id);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  }
}

function queueState(db) {
  const capacity = Number(
    db.prepare("SELECT capacity FROM queue_control WHERE id = 1").get().capacity,
  );
  const running = Number(
    db
      .prepare(
        `SELECT coalesce(sum(coalesce(slots, 1)), 0) AS n FROM requests
        JOIN admissions ON requests.id = admissions.request_id
        LEFT JOIN request_slots ON requests.id = request_slots.request_id`,
      )
      .get().n,
  );
  const queued = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM requests WHERE id NOT IN (SELECT request_id FROM admissions)",
      )
      .get().n,
  );
  return { capacity, running, queued };
}

/** Before every run, also before those of a merge check, which have 0. */
const holdSortKey = -1;
const isHeld = (db) =>
  Boolean(db.prepare("SELECT 1 FROM validation_waiting WHERE sort_key = ?").get(holdSortKey));

const mergeCheckRuns = (db) =>
  Boolean(db.prepare("SELECT 1 FROM merge_checks JOIN requests ON id = request_id").get());

/** Heavy jobs of a validation registry. A merge check counts as a running one. */
function heavyState(db) {
  const count = (admitted) =>
    Number(
      db
        .prepare(
          `SELECT count(*) AS n FROM requests
          WHERE (id IN (SELECT request_id FROM heavy_requests)
            OR id IN (SELECT request_id FROM merge_checks))
          AND id ${admitted ? "IN" : "NOT IN"} (SELECT request_id FROM admissions)`,
        )
        .get().n,
    );
  return { capacity: heavyCapacity, running: count(true), queued: count(false) };
}

export function heavyQueueState(path) {
  const db = database(path, true);
  try {
    pruneStaleRequests(db);
    return heavyState(db);
  } finally {
    db.close();
  }
}

/** Whether a merge check holds a place in this validation registry. */
export function mergeCheckHoldsPlace(path) {
  const db = database(path, true);
  try {
    pruneStaleRequests(db);
    return mergeCheckRuns(db);
  } finally {
    db.close();
  }
}

/**
 * Takes one place of a validation registry for a merge check, even if none is free. The place
 * belongs to the process of the whole check, not to the step that asks first. So it stays between
 * two steps, and like that of any dead owner it is free again once that process is gone, however
 * it ended. Scripts that know nothing of merge checks count it as an ordinary running job.
 */
export function holdMergeCheckPlace(path, owner) {
  const ownerIdentity = identity(owner);
  if (!ownerIdentity) return;
  const db = database(path, true);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const held = db
        .prepare(
          "SELECT identity FROM merge_checks JOIN requests ON id = request_id WHERE owner = ?",
        )
        .all(owner)
        .some((row) => sameIdentity(ownerIdentity, row.identity));
      if (!held) {
        const id = Number(
          db
            .prepare("INSERT INTO requests(owner, identity) VALUES (?, ?)")
            .run(owner, ownerIdentity).lastInsertRowid,
        );
        db.prepare("INSERT INTO admissions(request_id) VALUES (?)").run(id);
        db.prepare("INSERT INTO request_slots(request_id, slots) VALUES (?, 1)").run(id);
        // Older scripts remove a dead check's request, but don't know this table.
        db.exec("DELETE FROM merge_checks WHERE request_id NOT IN (SELECT id FROM requests)");
        db.prepare("INSERT INTO merge_checks(request_id) VALUES (?)").run(id);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

/**
 * Waits until nothing runs in this registry, and keeps everything else out until the returned
 * function is called. It only stays first in line: no script lets a run start before the first one,
 * also not an older script or a screenshot, which has no limit. Merge checks are not waited for.
 */
export async function holdQueue(path, { validation = false, capacity, deadline, onWait } = {}) {
  const ownerIdentity = identity(process.pid);
  if (!ownerIdentity) throw new Error("Cannot identify this process.");
  const db = database(path, validation, capacity);
  let id;
  const release = () => {
    db.exec("BEGIN IMMEDIATE");
    if (validation) db.prepare("DELETE FROM validation_waiting WHERE request_id = ?").run(id);
    db.prepare("DELETE FROM requests WHERE id = ?").run(id);
    db.exec("COMMIT");
    db.close();
  };
  db.exec("BEGIN IMMEDIATE");
  id = Number(
    db
      .prepare(
        validation
          ? "INSERT INTO requests(owner, identity) VALUES (?, ?)"
          : "INSERT INTO requests(id, owner, identity) SELECT min(0, coalesce(min(id), 0)) - 1, ?, ? FROM requests",
      )
      .run(process.pid, ownerIdentity).lastInsertRowid,
  );
  if (validation)
    db.prepare("INSERT INTO validation_waiting(request_id, sort_key) VALUES (?, ?)").run(
      id,
      holdSortKey,
    );
  db.exec("COMMIT");
  try {
    for (let told = false; ; told = true) {
      pruneStaleRequests(db);
      const running = db
        .prepare(
          `SELECT count(*) AS n FROM admissions WHERE request_id IN (SELECT id FROM requests)
          ${validation ? "AND request_id NOT IN (SELECT request_id FROM merge_checks)" : ""}`,
        )
        .get().n;
      if (!running) return release;
      if (Date.now() >= deadline) throw new Error("Running checks did not end in time.");
      if (!told) onWait?.(running);
      await delay(1_000);
    }
  } catch (error) {
    release();
    throw error;
  }
}

export function electronQueueState(
  queuePath = electronQueuePath(),
  validation = false,
  capacity = undefined,
) {
  const db = database(queuePath, validation, capacity);
  try {
    pruneStaleRequests(db);
    return queueState(db);
  } finally {
    db.close();
  }
}

// This is host queue control, not a per-process environment override. Every
// waiting supervisor observes the same limit, including live increases/decreases.
export function setElectronQueueCapacity(
  capacity,
  queuePath = electronQueuePath(),
  validation = false,
) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new Error("Queue capacity must be a positive integer.");
  const db = database(queuePath, validation);
  try {
    db.prepare("UPDATE queue_control SET capacity = ? WHERE id = 1").run(capacity);
    pruneStaleRequests(db);
    return queueState(db);
  } finally {
    db.close();
  }
}

// Nested harnesses and Playwright workers belong to the same admitted workflow.
// Verify ancestry, not just an inherited environment flag. Every detached
// Electron launch still passes through the executable handshake.
export function isElectronRun() {
  const owner = Number(process.env[marker]);
  if (!Number.isSafeInteger(owner) || owner <= 1 || !process.env.CAKE_ELECTRON_QUEUE_SOCKET)
    return false;
  return hasAncestor(owner);
}

export async function queueElectronEntrypoint(options = {}) {
  if (isElectronRun()) return;
  const code = await runElectronCommand(
    process.execPath,
    options.args ?? process.argv.slice(1),
    options,
  );
  process.exit(code);
}

/**
 * `pnpm electron:run <command>` keeps Cake's windows hidden and has a deadline. `--interactive`
 * drops the deadline and leaves visibility to the caller's environment: `pnpm dev` and
 * `start:direct` open a window, and `dev:agent` sets `CAKE_ELECTRON_SMOKE=1` to stay hidden.
 * A hidden run never uses the user's own Cake profile unless the caller names it.
 * `electron-vite dev` exits with Electron, without closing Vite, and can be killed before Vite
 * handles a signal. Its inspector record then stays, so the supervisor removes it.
 */
export function electronCommandLine(argv, env) {
  const interactive = argv[0] === "--interactive";
  const [command, ...args] = interactive ? argv.slice(1) : argv;
  if (!command || command.startsWith("--"))
    throw new Error(
      "Usage: node scripts/electron-run-queue.mjs [--interactive] <command> [args...]",
    );
  const hidden = !interactive || env.CAKE_ELECTRON_SMOKE === "1";
  return {
    command,
    args,
    options: {
      ...(interactive ? { timeoutMs: Infinity } : { env: { ...env, CAKE_ELECTRON_SMOKE: "1" } }),
      ...(hidden ? { temporaryState: true } : {}),
      ...(command === "electron-vite" && args[0] === "dev"
        ? { removeAfterRun: [inspectorRecord] }
        : {}),
    },
  };
}

/**
 * Each location the caller did not name, inside `directory`. Cake reads an empty value as unset.
 * The native build cache is in CAKE_HOME, so a full build in a new one compiles Swift for minutes.
 */
export function temporaryStateEnv(env, directory) {
  return {
    CAKE_BUILD_MODE: env.CAKE_BUILD_MODE || "slim",
    ...(env.CAKE_ELECTRON_USER_DATA
      ? {}
      : { CAKE_ELECTRON_USER_DATA: join(directory, "user-data") }),
    ...(env.CAKE_HOME ? {} : { CAKE_HOME: join(directory, "cake-home") }),
    ...(env.PI_CODING_AGENT_DIR
      ? {}
      : { PI_CODING_AGENT_DIR: join(directory, "pi"), PI_CODING_AGENT_SESSION_DIR: "" }),
  };
}

function duration(ms) {
  const seconds = Math.round(ms / 1_000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * Run one complete validation workflow. The supervisor survives caller death.
 * `workers` is the most applications the run can use at once. It starts with as many as are free,
 * at least one, and its command reads the number from CAKE_ELECTRON_WORKERS.
 * `unlimited` runs start at once; use a `queuePath` of their own, or they take slots from others.
 * `first` runs wait like others, but ahead of them. By default those of a merge check do.
 * Interactive apps (dev, start) pass `timeoutMs: Infinity` so they are never
 * killed by the validation deadline.
 */
export function runElectronCommand(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 30 * 60_000;
  if (timeoutMs !== Infinity && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0))
    throw new Error("Electron run timeout must be a positive integer in milliseconds or Infinity.");
  const workers = options.workers ?? 1;
  if (!Number.isSafeInteger(workers) || workers < 1)
    throw new Error("Electron workers must be a positive integer.");
  const queuePath = options.queuePath ?? electronQueuePath();
  return new Promise((resolve, reject) => {
    const supervisor = fork(modulePath, ["supervise"], {
      execArgv: [],
      detached: true,
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      env: process.env,
    });
    const abort = (signal) => {
      if (supervisor.connected)
        supervisor.send({ type: "cancel", signal: signal === "SIGTERM" ? "SIGTERM" : "SIGINT" });
    };
    const interrupt = () => abort("SIGINT");
    const terminate = () => abort("SIGTERM");
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    options.signal?.addEventListener("abort", abort, { once: true });
    let result;
    supervisor.on("message", (message) => {
      if (message.type === "result") result = message.code;
      options.onEvent?.(message);
    });
    supervisor.once("error", reject);
    supervisor.once("exit", (code) => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
      options.signal?.removeEventListener("abort", abort);
      if (result === undefined)
        reject(new Error(`Electron supervisor exited unexpectedly (${code}).`));
      else resolve(result);
    });
    supervisor.send({
      type: "run",
      command,
      args,
      cwd: options.cwd ?? process.cwd(),
      env: options.env ?? process.env,
      path: queuePath,
      // IPC is JSON: Infinity would arrive as null, so send null explicitly.
      timeoutMs: timeoutMs === Infinity ? null : timeoutMs,
      validation: options.validation,
      workers,
      unlimited: options.unlimited,
      first: options.first ?? (!options.validation && mergeCheckProcess() !== undefined),
      temporaryState: options.temporaryState,
      removeAfterRun: options.removeAfterRun,
    });
    if (options.signal?.aborted) abort();
  });
}

async function supervise() {
  let cancelled = false;
  let cancelSignal = "SIGINT";
  const cancel = (signal) => {
    cancelled = true;
    if (signal === "SIGTERM") cancelSignal = signal;
  };
  process.on("disconnect", cancel);
  process.on("SIGINT", () => cancel("SIGINT"));
  process.on("SIGTERM", () => cancel("SIGTERM"));
  const request = await new Promise((resolve) => {
    process.once("disconnect", () => resolve(null));
    process.on("message", (message) => {
      if (message.type === "cancel") cancel(message.signal);
      if (message.type === "run") resolve(message);
    });
  });
  if (!request) return;
  const validation = request.validation;
  const tag = validation ? "validation" : "electron";
  const lane = validation?.lane ? ` ${validation.lane}` : "";
  const db = database(request.path, Boolean(validation), validation?.capacity);
  const requestedAt = Date.now();
  let admittedAt;
  const ownerIdentity = identity(process.pid);
  if (!ownerIdentity) throw new Error("Cannot identify Electron supervisor process.");
  // The Electron queue goes by number, also in older scripts, so the first in line gets one below
  // all others.
  const id = Number(
    db
      .prepare(
        request.first && !validation
          ? "INSERT INTO requests(id, owner, identity) SELECT min(0, coalesce(min(id), 0)) - 1, ?, ? FROM requests"
          : "INSERT INTO requests(owner, identity) VALUES (?, ?)",
      )
      .run(process.pid, ownerIdentity).lastInsertRowid,
  );
  // Aging is a bounded priority credit: an expensive job older by 60 seconds
  // beats a newly queued fast job. FIFO breaks ties; no running job is preempted.
  const sortKey = validation && (request.first ? 0 : requestedAt + validation.priority * 30_000);
  // Another process may delete the ticket of a live waiter. The same number restores its place.
  const keepTicket = () => {
    const restored = db
      .prepare("INSERT OR IGNORE INTO requests(id, owner, identity) VALUES (?, ?, ?)")
      .run(id, process.pid, ownerIdentity).changes;
    if (validation)
      db.prepare(
        "INSERT OR IGNORE INTO validation_waiting(request_id, sort_key) VALUES (?, ?)",
      ).run(id, sortKey);
    if (validation?.heavy)
      db.prepare("INSERT OR IGNORE INTO heavy_requests(request_id) VALUES (?)").run(id);
    return restored > 0;
  };
  const notify = (message) => {
    if (process.connected) process.send(message);
  };
  let job;
  let jobIdentity;
  let unregisterJob;
  let stateDirectory;
  let server;
  const sockets = new Set();
  const registrations = new Set();
  // Each worker closes its application before it starts the next one; workers don't wait for each
  // other.
  const launchTails = new Map();
  const cleanupErrors = [];
  const socketPath = join("/tmp", `cake-er-${process.pid}-${randomUUID().slice(0, 8)}.sock`);
  let code = 1;
  let previousFeedback;
  let admittedState;
  let nextStaleProbe = 0;
  let runError;
  try {
    while (!cancelled) {
      // Process probes launch ps; recovery need not repeat on every admission tick.
      if (Date.now() >= nextStaleProbe) {
        // Only one validation waiter probes owners per interval, avoiding N² ps
        // subprocesses when many worktrees are queued. Crashes delay at most 5s.
        const probe =
          !validation ||
          db
            .prepare(`UPDATE validation_maintenance
          SET next_probe = ? WHERE id = 1 AND next_probe <= ? RETURNING id`)
            .get(Date.now() + 5_000, Date.now());
        if (probe) pruneStaleRequests(db);
        nextStaleProbe = Date.now() + (validation ? 5_000 : 1_000);
      }
      // Claim a slot atomically, in ticket order. Never hold the SQLite write
      // lock during process probes.
      db.exec("BEGIN IMMEDIATE");
      let position;
      let state;
      let admitted = false;
      let restored = false;
      let merging;
      let held;
      let heavy;
      try {
        restored = keepTicket();
        state = queueState(db);
        const waiting = validation
          ? db
              .prepare(`SELECT requests.id,
                requests.id IN (SELECT request_id FROM heavy_requests) AS heavy FROM requests
              JOIN validation_waiting ON requests.id = request_id
              WHERE requests.id NOT IN (SELECT request_id FROM admissions)
              ORDER BY sort_key, requests.id`)
              .all()
          : db
              .prepare(
                "SELECT id FROM requests WHERE id NOT IN (SELECT request_id FROM admissions) ORDER BY id",
              )
              .all();
        heavy = validation && heavyState(db);
        // Smaller jobs pass the heavy ones that wait for one of their own places.
        const head =
          heavy && heavy.running >= heavy.capacity ? waiting.find((row) => !row.heavy) : waiting[0];
        if ((request.unlimited || state.running < state.capacity) && head?.id === id) {
          const slots = request.unlimited
            ? request.workers
            : Math.min(request.workers, state.capacity - state.running);
          db.prepare("INSERT INTO admissions(request_id) VALUES (?)").run(id);
          db.prepare("INSERT INTO request_slots(request_id, slots) VALUES (?, ?)").run(id, slots);
          admitted = true;
          admittedState = {
            ...state,
            running: state.running + slots,
            queued: state.queued - 1,
            workers: slots,
          };
        }
        position = waiting.findIndex((row) => row.id === id) + 1;
        merging = validation && mergeCheckRuns(db);
        held = validation && isHeld(db);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (restored)
        console.error(`[cake:${tag}] ticket #${id} was removed while waiting; joined again`);
      if (admitted) {
        admittedAt = Date.now();
        break;
      }
      const heavyPlaces = validation?.heavy ? `, ${heavy.running}/${heavy.capacity} heavy` : "";
      const feedback = `${position}:${state.running}:${state.capacity}:${merging}:${held}${heavyPlaces}`;
      if (feedback !== previousFeedback) {
        console.error(
          `[cake:${tag}] queued #${id}${validation ? ` ${validation.label}` : ""}, position ${position} (${state.running}/${state.capacity}${lane} running${heavyPlaces}${merging ? ", one for a merge check" : ""}${held ? "; the shared packages are updated first" : ""}); Ctrl-C cancels`,
        );
        notify({ type: "queued", id, position, ...state });
        previousFeedback = feedback;
      }
      await delay(validation ? 750 : 100);
    }
    if (cancelled) {
      code = validation ? 128 + constants.signals[cancelSignal] : 130;
      return;
    }
    console.error(
      `[cake:${tag}] running #${id} (${admittedState.running}${request.unlimited ? " at once, no limit" : `/${admittedState.capacity}${lane}`}): ${validation?.label ?? `${request.command} ${request.args.join(" ")}`}`,
    );
    notify({ type: "running", id, ...admittedState });
    if (request.workers > 1)
      console.error(
        `[cake:${tag}] #${id} uses ${admittedState.workers} of ${request.workers} workers`,
      );
    // Playwright detaches Electron into another process group. Its executable
    // shim registers that group BEFORE launching Electron, so it cannot escape
    // run cleanup even when the runner is SIGKILLed.
    if (!validation) {
      server = createServer((socket) => {
        sockets.add(socket);
        let input = "";
        let registered = false;
        socket.on("data", (chunk) => {
          if (registered) return;
          input += chunk;
          if (!input.includes("\n")) return;
          registered = true;
          let message;
          try {
            message = JSON.parse(input.slice(0, input.indexOf("\n")));
          } catch {
            socket.destroy();
            return;
          }
          if (!Number.isSafeInteger(message.pid) || message.pid <= 1) {
            socket.destroy();
            return;
          }
          // Capture ownership while the registered shim is still waiting to start.
          const groupIdentity = identity(message.pid);
          // Serialize a worker's launches too, including Promise.all inside one test. A launch that
          // explicitly runs alongside the current application (a second desktop client of the
          // same test) starts now, within this run's admission, and later launches wait for it.
          const alongside = message.alongside === true;
          const worker = String(message.worker ?? "");
          const launchTail = launchTails.get(worker) ?? Promise.resolve();
          const previous = alongside ? Promise.resolve() : launchTail;
          const closed = new Promise((resolve) => socket.once("close", resolve));
          const registration = (async () => {
            await previous;
            if (socket.destroyed || cancelled) return;
            if (!groupIdentity) {
              // A test that timed out can end its launch before `ps` sees it. Nothing is left to own.
              if (!groupAlive(message.pid)) return;
              throw new Error(`Cannot identify application group ${message.pid}.`);
            }
            db.prepare("INSERT INTO electron_groups(request_id, pid) VALUES (?, ?)").run(
              id,
              message.pid,
            );
            const unregister = registerValidationGroup(request, message.pid);
            console.error(`[cake:electron] starting application within #${id}`);
            socket.write("start\n");
            await closed;
            await cleanupGroup(message.pid, groupIdentity);
            unregister?.();
            db.prepare("DELETE FROM electron_groups WHERE pid = ?").run(message.pid);
          })();
          registrations.add(registration);
          // Observe rejection immediately, even if it settles before shutdown.
          // A discarded .finally() would create another rejecting promise.
          const settled = registration.then(
            () => registrations.delete(registration),
            (error) => {
              registrations.delete(registration);
              cleanupErrors.push(
                new Error(`Application group ${message.pid} cleanup failed.`, { cause: error }),
              );
              cancel("SIGTERM");
            },
          );
          launchTails.set(worker, alongside ? Promise.all([launchTail, settled]) : settled);
        });
        socket.on("error", () => {});
        socket.on("close", () => sockets.delete(socket));
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
      });
      await chmod(socketPath, 0o600);
      request.env = {
        ...request.env,
        CAKE_ELECTRON_QUEUE_SOCKET: socketPath,
        CAKE_ELECTRON_WORKERS: String(admittedState.workers),
      };
    }
    if (request.temporaryState) {
      stateDirectory = await mkdtemp(join(tmpdir(), "cake-electron-state-"));
      const state = temporaryStateEnv(request.env, stateDirectory);
      request.env = { ...request.env, ...state };
      const locations = Object.entries(state)
        .filter(([, value]) => value.startsWith(stateDirectory))
        .map(([name, value]) => `${name}=${value}`);
      if (locations.length)
        console.error(`[cake:electron] temporary state, removed on exit: ${locations.join(" ")}`);
    }
    // Bootstrap waits for 'start'. Persist ownership BEFORE it can launch any
    // application, closing the spawn/register crash window.
    job = fork(modulePath, ["job"], {
      execArgv: [],
      detached: true,
      cwd: request.cwd,
      env: request.env,
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    let done;
    let failure;
    job.on("error", (error) => {
      failure = error;
    });
    job.on("exit", (exitCode) => {
      done ??= exitCode ?? 1;
    });
    job.on("message", (message) => {
      if (message.type === "done") done = message.code;
    });
    jobIdentity = identity(job.pid);
    db.prepare("UPDATE requests SET group_id = ? WHERE id = ?").run(job.pid, id);
    unregisterJob = registerValidationGroup(request, job.pid);
    job.send({ ...request, type: "start" });
    const deadline = request.timeoutMs === null ? Infinity : Date.now() + request.timeoutMs;
    while (done === undefined && !failure && !cancelled && Date.now() < deadline)
      await delay(validation ? 250 : 50);
    if (failure) throw failure;
    code = cancelled
      ? validation
        ? 128 + constants.signals[cancelSignal]
        : 130
      : done === undefined
        ? 124
        : done;
    if (code === 124) console.error(`[cake:${tag}] timed out #${id}`);
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    const attempt = async (label, action) => {
      try {
        await action();
      } catch (error) {
        cleanupErrors.push(new Error(`${label} failed for ${tag} run #${id}.`, { cause: error }));
      }
    };
    try {
      // Close the private channel first; shims clean up their own groups on EOF.
      for (const socket of sockets) socket.destroy();
      if (server)
        await attempt(
          "Registration server close",
          () =>
            new Promise((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            ),
        );
      await attempt("Registration socket removal", () => rm(socketPath, { force: true }));
      // Every registration has an immediate rejection handler. The serialized
      // tails always fulfill, but retain failures above for diagnostics.
      await Promise.all(launchTails.values());
      if (job?.pid)
        await attempt("Job group cleanup", () =>
          cleanupGroup(
            job.pid,
            jobIdentity,
            validation && cancelled ? cancelSignal : "SIGTERM",
            validation && cancelled ? 1_000 : 250,
          ),
        );
      // A run canceled while queued started nothing, so the files are not its own.
      // Before the slot is released: the next run in this directory writes them again.
      if (job && !cleanupErrors.length)
        for (const file of request.removeAfterRun ?? [])
          await attempt(`Removal of ${file}`, () =>
            rm(resolve(request.cwd, file), { force: true }),
          );
      // Don't wait forever on a group we could not clean up. Preserve its queue
      // ownership for stale-owner recovery rather than falsely releasing a slot.
      if (!cleanupErrors.length)
        await attempt("Admission release", async () => {
          while (
            db
              .prepare("SELECT pid FROM electron_groups WHERE request_id = ?")
              .all(id)
              .some((group) => groupAlive(group.pid))
          )
            await delay(100);
          db.prepare("DELETE FROM electron_groups WHERE request_id = ?").run(id);
          unregisterJob?.();
          if (validation)
            for (const table of ["validation_waiting", "heavy_requests"])
              db.prepare(`DELETE FROM ${table} WHERE request_id = ?`).run(id);
          db.prepare("DELETE FROM requests WHERE id = ?").run(id);
          db.prepare("DELETE FROM admissions WHERE request_id = ?").run(id);
          db.prepare("DELETE FROM request_slots WHERE request_id = ?").run(id);
          console.error(
            `[cake:${tag}] released #${id}: waited ${duration((admittedAt ?? Date.now()) - requestedAt)}, ${admittedAt ? `ran ${duration(Date.now() - admittedAt)}` : "never ran"}`,
          );
        });
      // Only once every process of the run is gone, so nothing writes the state again.
      if (stateDirectory && !cleanupErrors.length)
        await attempt("Temporary state removal", () =>
          rm(stateDirectory, { recursive: true, force: true, maxRetries: 5 }),
        );
    } finally {
      await attempt("Queue database close", () => db.close());
      // Even failed cleanup must settle IPC and let the bootstrap's EOF fallback run.
      if (job?.connected) job.disconnect();
      if (!cleanupErrors.length) notify({ type: "result", code });
      if (process.connected) process.disconnect();
    }
    if (cleanupErrors.length)
      // Preserve any primary failure as well as cleanup errors when overriding
      // the pending return/throw: failed cleanup must never report success.
      throw new AggregateError(
        runError ? [runError, ...cleanupErrors] : cleanupErrors,
        `[cake:${tag}] cleanup failed for #${id}`,
      );
  }
}

async function bootstrap() {
  // Stay group leader until the supervisor has cleaned up every descendant.
  // If the supervisor crashes, IPC EOF triggers our own group cleanup.
  process.on("SIGTERM", () => {});
  process.on("SIGINT", () => {});
  process.on("disconnect", () => {
    process.kill(-process.pid, "SIGTERM");
    setTimeout(() => process.kill(-process.pid, "SIGKILL"), 250);
  });
  const request = await new Promise((resolve) => process.once("message", resolve));
  const child = spawn(request.command, request.args, {
    cwd: request.cwd,
    env: {
      ...request.env,
      ...(request.validation
        ? { CAKE_VALIDATION_RUN: JSON.stringify({ owner: process.pid, path: request.path }) }
        : { [marker]: String(process.pid) }),
    },
    stdio: "inherit",
  });
  const report = (code) => {
    if (process.connected) process.send({ type: "done", code });
  };
  child.once("error", (error) => {
    console.error(`[cake:electron] launch failed: ${error.message}`);
    report(1);
  });
  child.once("exit", (code, signal) =>
    report(signal ? (request.validation ? 128 + constants.signals[signal] : 1) : (code ?? 1)),
  );
}

if (process.argv[1] === modulePath) {
  const mode = process.argv[2];
  if (mode === "supervise") await supervise();
  else if (mode === "job") await bootstrap();
  else {
    const { command, args, options } = electronCommandLine(process.argv.slice(2), process.env);
    if (mode === "--interactive") await nameElectron();
    process.exitCode = await runElectronCommand(command, args, options);
  }
}
