import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import setup from "../../scripts/electron-playwright-setup";
import type { FullConfig } from "@playwright/test";
import {
  electronCapacity,
  electronCommandLine,
  electronQueueState,
  setElectronQueueCapacity,
  temporaryStateEnv,
} from "../../scripts/electron-run-queue.mjs";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { writeWholeFile } from "../helpers/write-whole-file";

const clientPath = fileURLToPath(new URL("../fixtures/electron-queue-client.mjs", import.meta.url));
const jobPath = fileURLToPath(new URL("../fixtures/electron-queue-job.mjs", import.meta.url));
const queueModule = resolve("scripts/electron-run-queue.mjs");
const cleanupFault = new URL("../fixtures/electron-queue-cleanup-fault.mjs", import.meta.url).href;
type Event = {
  type: string;
  code?: number;
  position?: number;
  capacity?: number;
  running?: number;
  error?: string;
};
type Client = {
  process: ChildProcess;
  events: Event[];
  exit: Promise<number | null>;
  stderr: () => string;
};
let root: string;
let queuePath: string;
let clients: Client[];

beforeEach(async () => {
  // The merge queue may run this suite, but its fake runs are not steps of that check.
  vi.stubEnv("CAKE_MERGE_CHECK", undefined);
  root = await realpath(await mkdtemp(join(tmpdir(), "cake-queue-test-")));
  queuePath = join(root, "queue.sqlite");
  clients = [];
  setElectronQueueCapacity(1, queuePath);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const client of clients) if (client.process.connected) client.process.send({ cancel: true });
  await Promise.all(clients.map((client) => client.exit));
  await rm(root, { recursive: true, force: true });
});

function start(
  name: string,
  options: {
    cwd?: string;
    mode?: string;
    timeoutMs?: number | "Infinity";
    workers?: number;
    unlimited?: boolean;
    command?: string;
    cleanupFault?: "EIO" | "EPERM";
    temporaryState?: NodeJS.ProcessEnv;
    removeAfterRun?: string[];
  } = {},
) {
  const env = { ...process.env, ...options.temporaryState };
  if (options.cleanupFault) {
    env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${cleanupFault}`;
    env.CAKE_TEST_CLEANUP_FAULT = options.cleanupFault;
    env.CAKE_TEST_CLEANUP_ROOT = root;
  }
  const child = fork(
    clientPath,
    [
      JSON.stringify({
        command: options.command ?? process.execPath,
        args: options.command ? [] : [jobPath, root, name, options.mode ?? "wait"],
        queuePath,
        cwd: options.cwd ?? root,
        timeoutMs: options.timeoutMs ?? 15_000,
        workers: options.workers,
        unlimited: options.unlimited,
        temporaryState: options.temporaryState !== undefined,
        removeAfterRun: options.removeAfterRun,
      }),
    ],
    {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      env,
    },
  );
  const events: Event[] = [];
  let stderr = "";
  child.stderr!.on("data", (chunk) => {
    stderr += chunk;
  });
  // SAFETY: The isolated client fixture sends only queue events and its terminal result.
  child.on("message", (event) => events.push(event as Event));
  const exit = new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code && !events.some((event) => event.type === "finished" || event.type === "failed"))
        events.push({ type: "unexpected-exit", error: stderr });
      resolveExit(code);
    });
  });
  const client = { process: child, events, exit, stderr: () => stderr };
  clients.push(client);
  return client;
}
async function event(client: Client, type: string) {
  await expect
    .poll(() => client.events.find((entry) => entry.type === type), { timeout: 10_000 })
    .toBeDefined();
  return client.events.find((entry) => entry.type === type)!;
}
async function started(name: string): Promise<{
  pid: number;
  cwd: string;
  workers: string;
  state: Record<string, string | undefined>;
}> {
  const path = join(root, `${name}.started`);
  try {
    await expect.poll(() => existsSync(path), { timeout: 10_000 }).toBe(true);
  } catch (error) {
    throw new Error(`${String(error)}\n${clients.map((client) => client.stderr()).join("\n")}`, {
      cause: error,
    });
  }
  return JSON.parse(await readFile(path, "utf8"));
}
async function release(name: string, code = 0) {
  writeWholeFile(join(root, `${name}.release`), String(code));
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function rows(table: "requests" | "electron_groups" | "admissions") {
  const db = new DatabaseSync(queuePath);
  try {
    return db.prepare(`SELECT * FROM ${table}`).all();
  } finally {
    db.close();
  }
}
async function empty() {
  await expect.poll(() => rows("requests"), { timeout: 10_000 }).toEqual([]);
  expect(rows("electron_groups")).toEqual([]);
  expect(rows("admissions")).toEqual([]);
}

it("uses one host path despite worktree/profile/home/temp environment differences", async () => {
  const paths = [];
  for (const name of ["worktree-a", "worktree-b"]) {
    const cwd = join(root, name);
    await mkdir(cwd);
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { electronQueuePath } from ${JSON.stringify(queueModule)}; console.log(electronQueuePath());`,
      ],
      {
        cwd,
        env: { ...process.env, HOME: cwd, CAKE_HOME: cwd, TMPDIR: cwd },
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(0);
    paths.push(result.stdout.trim());
  }
  expect(paths[0]).toBe(paths[1]);
  expect(paths[0]).toMatch(/^\/tmp\/cake-electron-runs-\d+\.sqlite$/);
});

it("serializes independent processes in different worktrees in FIFO order and releases on success", async () => {
  const a = join(root, "worktree-a");
  const b = join(root, "worktree-b");
  await Promise.all([mkdir(a), mkdir(b)]);
  const first = start("first", { cwd: a });
  expect((await started("first")).cwd).toBe(a);
  expect(await event(first, "running")).toMatchObject({ capacity: 1, running: 1, queued: 0 });
  const second = start("second", { cwd: b });
  expect((await event(second, "queued")).position).toBe(1);
  const third = start("third", { cwd: a });
  expect((await event(third, "queued")).position).toBe(2);
  expect(existsSync(join(root, "second.started"))).toBe(false);
  await release("first");
  expect(await first.exit).toBe(0);
  expect((await started("second")).cwd).toBe(b);
  expect(existsSync(join(root, "third.started"))).toBe(false);
  await release("second");
  expect(await second.exit).toBe(0);
  await started("third");
  await release("third");
  expect(await third.exit).toBe(0);
  await empty();
}, 20_000);

it("cancels a queued request without starting it or delaying the next ticket", async () => {
  const first = start("first");
  await started("first");
  const cancelled = start("cancelled");
  await event(cancelled, "queued");
  const next = start("next");
  await event(next, "queued");
  cancelled.process.send({ cancel: true });
  expect(await cancelled.exit).toBe(130);
  expect(existsSync(join(root, "cancelled.started"))).toBe(false);
  await release("first");
  expect(await first.exit).toBe(0);
  await started("next");
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 20_000);

it("starts a queued run whose ticket disappeared, in its old place", async () => {
  const first = start("first");
  await started("first");
  const waiter = start("waiter");
  await event(waiter, "queued");
  const next = start("next");
  await event(next, "queued");
  const db = new DatabaseSync(queuePath);
  try {
    db.exec(
      "DELETE FROM requests WHERE id = (SELECT id FROM requests ORDER BY id LIMIT 1 OFFSET 1)",
    );
  } finally {
    db.close();
  }
  await expect
    .poll(waiter.stderr, { timeout: 10_000 })
    .toContain("was removed while waiting; joined again");
  await release("first");
  expect(await first.exit).toBe(0);
  await started("waiter");
  expect(existsSync(join(root, "next.started"))).toBe(false);
  await release("waiter");
  expect(await waiter.exit).toBe(0);
  await started("next");
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 30_000);

it("releases after job failure and executable launch failure", async () => {
  const failed = start("failed");
  await started("failed");
  await release("failed", 7);
  expect(await failed.exit).toBe(7);
  await empty();
  const missing = start("missing", { command: join(root, "not-an-executable") });
  expect(await missing.exit).toBe(1);
  await empty();
  const next = start("next");
  await started("next");
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 20_000);

it("cleans up an aborted running job and a timed-out job before releasing admission", async () => {
  const aborted = start("aborted");
  const first = await started("aborted");
  aborted.process.send({ cancel: true });
  expect(await aborted.exit).toBe(130);
  expect(alive(first.pid)).toBe(false);
  await empty();
  const timedOut = start("timed-out", { timeoutMs: 1_500 });
  const second = await started("timed-out");
  expect(await timedOut.exit).toBe(124);
  expect(alive(second.pid)).toBe(false);
  await empty();
}, 20_000);

it("runs interactive jobs without a deadline until they finish", async () => {
  const interactive = start("interactive", { timeoutMs: "Infinity" });
  await started("interactive");
  await release("interactive");
  expect(await interactive.exit).toBe(0);
  await empty();
}, 20_000);

it("survives caller SIGKILL and cleans detached application groups before admitting the next run", async () => {
  const crashed = start("crashed", { mode: "detached" });
  const app = await started("crashed");
  const next = start("next");
  await event(next, "queued");
  crashed.process.kill("SIGKILL");
  await crashed.exit;
  await started("next");
  expect(alive(app.pid)).toBe(false);
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 20_000);

it("recovers stale supervisor ownership after SIGKILL without overlapping its surviving job", async () => {
  const crashed = start("crashed", { mode: "detached" });
  const app = await started("crashed");
  const owner = Number(rows("requests")[0]!.owner);
  const next = start("next");
  await event(next, "queued");
  process.kill(owner, "SIGKILL");
  expect(await crashed.exit).toBe(1);
  await started("next");
  expect(alive(app.pid)).toBe(false);
  await release("next");
  expect(await next.exit, next.stderr()).toBe(0);
  await empty();
}, 20_000);

it("reclaims a crashed queued supervisor without ever launching its job", async () => {
  const first = start("first");
  await started("first");
  const crashed = start("crashed-queued");
  await event(crashed, "queued");
  const owner = rows("requests").find((row) => row.group_id === null)!;
  process.kill(Number(owner.owner), "SIGKILL");
  expect(await crashed.exit).toBe(1);
  const next = start("next");
  await event(next, "queued");
  await release("first");
  expect(await first.exit).toBe(0);
  await started("next");
  expect(existsSync(join(root, "crashed-queued.started"))).toBe(false);
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 20_000);

it("serializes parallel detached launches within one admitted runner", async () => {
  const run = start("parallel", { mode: "parallel" });
  // Connection order, not process creation order, determines FIFO admission.
  await expect
    .poll(
      () =>
        ["parallel", "parallel-second"].filter((name) => existsSync(join(root, `${name}.started`))),
      { timeout: 10_000 },
    )
    .toHaveLength(1);
  const first = existsSync(join(root, "parallel.started")) ? "parallel" : "parallel-second";
  const second = first === "parallel" ? "parallel-second" : "parallel";
  const app = await started(first);
  await release(first);
  await started(second);
  expect(alive(app.pid)).toBe(false);
  await release(second);
  expect(await run.exit).toBe(0);
  await empty();
}, 20_000);

it("starts an explicitly alongside launch while the run's current application stays open", async () => {
  const run = start("alongside", { mode: "alongside" });
  const first = await started("alongside");
  const second = await started("alongside-second");
  expect([alive(first.pid), alive(second.pid)]).toEqual([true, true]);
  await release("alongside-second");
  await release("alongside");
  expect(await run.exit).toBe(0);
  await empty();
}, 20_000);

it("continues a run after a launch that ended before it was identified", async () => {
  const run = start("next", { mode: "ended-launch" });
  await started("next");
  await release("next");
  expect(await run.exit).toBe(0);
  expect(rows("requests")).toHaveLength(0);
});
it("lets the workers of one run keep their applications open at the same time", async () => {
  const run = start("app", { mode: "workers" });
  const [first, second] = [await started("app-0"), await started("app-1")];
  expect([alive(first.pid), alive(second.pid)]).toEqual([true, true]);
  await release("app-0");
  await release("app-1");
  expect(await run.exit).toBe(0);
  await empty();
}, 20_000);

it("grants a run its workers from the free slots and gives them all back", async () => {
  setElectronQueueCapacity(6, queuePath);
  const first = start("first", { workers: 4 });
  expect((await started("first")).workers).toBe("4");
  expect(electronQueueState(queuePath)).toEqual({ capacity: 6, running: 4, queued: 0 });
  const second = start("second", { workers: 4 });
  expect((await started("second")).workers).toBe("2");
  expect(electronQueueState(queuePath)).toEqual({ capacity: 6, running: 6, queued: 0 });
  const third = start("third");
  await event(third, "queued");
  await release("first");
  expect(await first.exit).toBe(0);
  expect((await started("third")).workers).toBe("1");
  expect(electronQueueState(queuePath)).toEqual({ capacity: 6, running: 3, queued: 0 });
  await Promise.all([release("second"), release("third")]);
  expect(await Promise.all([second.exit, third.exit])).toEqual([0, 0]);
  await empty();
}, 30_000);

it("puts a run of a merge check first in line, where it waits for a free slot", async () => {
  const active = start("active");
  await started("active");
  const session = start("session");
  await event(session, "queued");
  vi.stubEnv("CAKE_MERGE_CHECK", String(process.pid));
  const check = start("check");
  expect((await event(check, "queued")).position).toBe(1);
  expect(electronQueueState(queuePath)).toEqual({ capacity: 1, running: 1, queued: 2 });
  await release("active");
  expect(await active.exit).toBe(0);
  await started("check");
  expect(existsSync(join(root, "session.started"))).toBe(false);
  await release("check");
  expect(await check.exit).toBe(0);
  await started("session");
  await release("session");
  expect(await session.exit).toBe(0);
  await empty();
}, 20_000);

it("takes back every slot of a crashed run", async () => {
  setElectronQueueCapacity(4, queuePath);
  const crashed = start("crashed", { workers: 4 });
  await started("crashed");
  const next = start("next", { workers: 3 });
  await event(next, "queued");
  process.kill(Number(rows("requests")[0]!.owner), "SIGKILL");
  expect(await crashed.exit).toBe(1);
  expect((await started("next")).workers).toBe("3");
  expect(electronQueueState(queuePath)).toEqual({ capacity: 4, running: 3, queued: 0 });
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 20_000);

it("keeps nested run steps inside the run but gives work Cake starts its own admission", async () => {
  // The user's Cake runs inside `pnpm dev`; its agents' `pnpm test:electron:run` must not join it.
  const run = start("boundary", { mode: "boundary" });
  expect(await run.exit).toBe(0);
  expect(JSON.parse(await readFile(join(root, "boundary.json"), "utf8"))).toEqual({
    runStep: { nested: true, socket: true },
    startedByApp: { nested: false, socket: false },
  });
  for (const entry of ["src/main/main-bootstrap.ts", "src/server/main.ts"])
    expect(readFileSync(entry, "utf8")).toContain("\nleaveLaunchingRun(process.env);\n");
  await empty();
}, 20_000);

it("observes a registration cleanup rejection and still cleans the enclosing job before shutdown", async () => {
  const run = start("cleanup-failure", { mode: "detached", cleanupFault: "EIO" });
  const app = await started("cleanup-failure");
  const jobGroup = Number(rows("requests")[0]!.group_id);
  await release("cleanup-failure");
  expect(await run.exit, run.stderr()).toBe(1);
  expect(run.stderr()).toContain("Application group");
  expect(run.stderr()).toContain("injected registration cleanup EIO");
  expect(run.stderr()).toContain("AggregateError");
  expect(run.stderr()).not.toContain("node:internal/process/promises");
  expect(await readFile(join(root, "cleanup-signals"), "utf8")).toContain(`-${jobGroup} SIGTERM`);
  expect(alive(app.pid)).toBe(false);
  // Failed cleanup retains ownership rather than advertising a false release.
  expect(rows("admissions")).toHaveLength(1);
  expect(run.stderr()).not.toContain("released #");
  await expect.poll(() => electronQueueState(queuePath).running, { timeout: 10_000 }).toBe(0);
  await empty();
}, 20_000);

it("settles registration cleanup when an exiting process group probe reports EPERM", async () => {
  const run = start("cleanup-exit", { mode: "detached", cleanupFault: "EPERM" });
  await started("cleanup-exit");
  await release("cleanup-exit");
  expect(await run.exit, run.stderr()).toBe(0);
  expect(run.stderr()).not.toContain("cleanup failed");
  await empty();
}, 20_000);

it("starts with the default capacity and validates one shared host capacity across independent processes", () => {
  const path = join(root, "default.sqlite");
  expect(electronQueueState(path)).toEqual({
    capacity: electronCapacity,
    running: 0,
    queued: 0,
  });
  expect(setElectronQueueCapacity(4, path)).toEqual({ capacity: 4, running: 0, queued: 0 });
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { electronQueueState } from ${JSON.stringify(queueModule)}; console.log(JSON.stringify(electronQueueState(${JSON.stringify(path)})));`,
    ],
    { cwd: root, env: { ...process.env, CAKE_HOME: root, TMPDIR: root }, encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ capacity: 4, running: 0, queued: 0 });
  for (const invalid of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ])
    expect(() => setElectronQueueCapacity(invalid, path)).toThrow("positive integer");
  expect(electronQueueState(path).capacity).toBe(4);
});

it.each([3, 4])(
  "admits at most %i independent runs across worktrees and queues overflow FIFO",
  async (capacity) => {
    setElectronQueueCapacity(capacity, queuePath);
    const directories = [join(root, "worktree-a"), join(root, "worktree-b")];
    await Promise.all(directories.map((path) => mkdir(path)));
    const running = [];
    for (let i = 0; i < capacity; i++) {
      running.push(start(`active-${i}`, { cwd: directories[i % 2] }));
      await started(`active-${i}`);
    }
    const first = start("overflow-first");
    expect((await event(first, "queued")).position).toBe(1);
    const second = start("overflow-second");
    expect((await event(second, "queued")).position).toBe(2);
    expect(electronQueueState(queuePath)).toEqual({ capacity, running: capacity, queued: 2 });
    expect(existsSync(join(root, "overflow-first.started"))).toBe(false);
    await release("active-0");
    expect(await running[0]!.exit).toBe(0);
    await started("overflow-first");
    expect(existsSync(join(root, "overflow-second.started"))).toBe(false);
    expect(electronQueueState(queuePath)).toEqual({ capacity, running: capacity, queued: 1 });
    await release("overflow-first");
    expect(await first.exit, first.stderr()).toBe(0);
    await started("overflow-second");
    for (let i = 1; i < capacity; i++) await release(`active-${i}`);
    await release("overflow-second");
    expect(await Promise.all([...running.map((client) => client.exit), second.exit])).toEqual(
      Array(capacity + 1).fill(0),
    );
    await empty();
  },
  30_000,
);

it("atomically limits a burst of simultaneous independent callers to three slots", async () => {
  setElectronQueueCapacity(3, queuePath);
  const burst = Array.from({ length: 6 }, (_, i) => start(`burst-${i}`));
  await expect
    .poll(() => burst.filter((client) => client.events.at(-1)?.type === "running").length, {
      timeout: 10_000,
    })
    .toBe(3);
  await expect
    .poll(() => burst.filter((client) => client.events.at(-1)?.type === "queued").length, {
      timeout: 10_000,
    })
    .toBe(3);
  expect(electronQueueState(queuePath)).toEqual({ capacity: 3, running: 3, queued: 3 });
  const tickets = rows("requests")
    .map((row) => Number(row.id))
    .sort((a, b) => a - b);
  expect(
    rows("admissions")
      .map((row) => Number(row.request_id))
      .sort((a, b) => a - b),
  ).toEqual(tickets.slice(0, 3));
  for (let i = 0; i < burst.length; i++) await release(`burst-${i}`);
  expect(await Promise.all(burst.map((client) => client.exit))).toEqual(Array(6).fill(0));
  await empty();
}, 30_000);

it("starts unlimited runs at once, and leaves no ticket behind", async () => {
  const shots = ["shot-0", "shot-1", "shot-2"].map((name) => start(name, { unlimited: true }));
  for (let i = 0; i < shots.length; i++) await started(`shot-${i}`);
  expect(electronQueueState(queuePath)).toEqual({ capacity: 1, running: 3, queued: 0 });
  shots[0]!.process.send({ cancel: true });
  expect(await shots[0]!.exit).toBe(130);
  for (let i = 1; i < shots.length; i++) await release(`shot-${i}`);
  await Promise.all(shots.map((client) => client.exit));
  await empty();
}, 30_000);

it("applies live capacity changes without stopping active runs or admitting above a reduced limit", async () => {
  const first = start("first");
  const a = await started("first");
  const second = start("second");
  await event(second, "queued");
  const third = start("third");
  await event(third, "queued");
  setElectronQueueCapacity(3, queuePath);
  const b = await started("second");
  const c = await started("third");
  expect(setElectronQueueCapacity(1, queuePath)).toEqual({ capacity: 1, running: 3, queued: 0 });
  expect([a, b, c].every((job) => alive(job.pid))).toBe(true);
  const next = start("next");
  await event(next, "queued");
  await release("first");
  expect(await first.exit).toBe(0);
  await release("second");
  expect(await second.exit).toBe(0);
  expect(existsSync(join(root, "next.started"))).toBe(false);
  await release("third");
  expect(await third.exit).toBe(0);
  await started("next");
  await release("next");
  expect(await next.exit).toBe(0);
  await empty();
}, 30_000);

it("releases only a crashed run's slot while other admitted runs remain alive", async () => {
  setElectronQueueCapacity(3, queuePath);
  const crashed = start("crashed", { mode: "detached" });
  const a = await started("crashed");
  const second = start("second");
  const b = await started("second");
  const third = start("third");
  const c = await started("third");
  const next = start("next");
  await event(next, "queued");
  crashed.process.kill("SIGKILL");
  await crashed.exit;
  await started("next");
  expect(alive(a.pid)).toBe(false);
  expect([b, c].every((job) => alive(job.pid))).toBe(true);
  expect(electronQueueState(queuePath)).toEqual({ capacity: 3, running: 3, queued: 0 });
  await Promise.all([release("second"), release("third"), release("next")]);
  expect(await Promise.all([second.exit, third.exit, next.exit])).toEqual([0, 0, 0]);
  await empty();
}, 30_000);

it("routes maintained Playwright imports and package launch commands through the gate", () => {
  const paths = globSync([
    "tests/electron/**/*.ts",
    "tests/integration/**/*.ts",
    "scripts/**/*.{ts,mjs}",
  ]);
  const bypasses = paths.filter((path) => {
    if (path === "scripts/queued-electron.mjs") return false;
    return /import\s*\{[^}]*\b_electron\b[^}]*\}\s*from\s*["']@playwright\/test["']/.test(
      readFileSync(path, "utf8"),
    );
  });
  expect(bypasses).toEqual([]);
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const name of ["dev", "dev:agent", "dev:manual", "start:direct"])
    // Interactive apps must never hit the validation deadline (exit 124).
    expect(scripts[name]).toContain("scripts/electron-run-queue.mjs --interactive ");
  expect(readFileSync("scripts/start-snapshot.mjs", "utf8")).toContain(
    "await queueElectronEntrypoint({ timeoutMs: Infinity })",
  );
  expect(readFileSync("playwright.performance.config.ts", "utf8")).toContain(
    "await queueElectronEntrypoint()",
  );
  // Screenshots are supervised too, but have no limit.
  expect(readFileSync("scripts/visual-capture/run.mjs", "utf8")).toContain(
    "await queueElectronEntrypoint({ queuePath: electronCapturePath(), unlimited: true })",
  );
  // The main suite may pass a whole-suite deadline but must still enter the gate.
  expect(readFileSync("playwright.config.ts", "utf8")).toMatch(/await queueElectronEntrypoint\(/);
});

it("keeps windows hidden for every command except the ones a person uses to see the app", () => {
  expect(
    electronCommandLine(["electron-vite", "dev", "--inspect", "9230"], { HOME: "/h" }),
  ).toEqual({
    command: "electron-vite",
    args: ["dev", "--inspect", "9230"],
    options: {
      env: { HOME: "/h", CAKE_ELECTRON_SMOKE: "1" },
      temporaryState: true,
      removeAfterRun: [".r-state-tree-inspector.json"],
    },
  });
  expect(electronCommandLine(["--interactive", "electron-vite", "dev"], {}).options).toEqual({
    timeoutMs: Infinity,
    removeAfterRun: [".r-state-tree-inspector.json"],
  });
  expect(
    electronCommandLine(["--interactive", "electron-vite", "preview"], {}).options,
  ).not.toHaveProperty("removeAfterRun");
  expect(() => electronCommandLine(["--no-timeout", "electron-vite"], {})).toThrow("Usage");
});

it("hides the dev command for agents and shows the ones for people", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  const launch = (name: string) => {
    const words: string[] = scripts[name].split(" ");
    const node = words.indexOf("node");
    const env = Object.fromEntries(words.slice(0, node).map((word) => word.split("=")));
    const { args, options } = electronCommandLine(words.slice(node + 2), env);
    return { args, options, hidden: (options.env ?? env).CAKE_ELECTRON_SMOKE === "1" };
  };
  const agent = launch("dev:agent");
  expect(agent).toMatchObject({
    hidden: true,
    options: { timeoutMs: Infinity, temporaryState: true },
  });
  const removeAfterRun = [".r-state-tree-inspector.json"];
  for (const [name, expected] of [
    ["dev", { timeoutMs: Infinity, removeAfterRun }],
    ["dev:manual", { timeoutMs: Infinity, removeAfterRun }],
    ["start:direct", { timeoutMs: Infinity }],
  ] as const) {
    const { hidden, options } = launch(name);
    expect({ name, hidden, options }).toEqual({ name, hidden: false, options: expected });
  }
  expect(scripts.start).toBe("node scripts/start-snapshot.mjs");
  expect(readFileSync("scripts/start-snapshot.mjs", "utf8")).not.toContain("CAKE_ELECTRON_SMOKE");
});

it("lets the caller choose the debugging port of the dev command for agents", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  const port = (env: NodeJS.ProcessEnv) =>
    spawnSync(
      "sh",
      ["-c", scripts["dev:agent"].replace(/ node .*/, " printenv REMOTE_DEBUGGING_PORT")],
      { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" },
    ).stdout.trim();
  expect(port({})).toBe("9222");
  expect(port({ REMOTE_DEBUGGING_PORT: "9333" })).toBe("9333");
  // A flag in the script would make a second `--remoteDebuggingPort` invalid.
  expect(scripts["dev:agent"]).not.toContain("--remoteDebuggingPort");
});

it("names temporary state only for the locations the caller left out", () => {
  const temporary = {
    CAKE_ELECTRON_USER_DATA: "/t/user-data",
    CAKE_HOME: "/t/cake-home",
    CAKE_BUILD_MODE: "slim",
    PI_CODING_AGENT_DIR: "/t/pi",
    PI_CODING_AGENT_SESSION_DIR: "",
  };
  expect(temporaryStateEnv({}, "/t")).toEqual(temporary);
  // Cake falls back to the user's own state for an empty value.
  expect(
    temporaryStateEnv(
      { CAKE_ELECTRON_USER_DATA: "", CAKE_HOME: "", PI_CODING_AGENT_DIR: "" },
      "/t",
    ),
  ).toEqual(temporary);
  expect(temporaryStateEnv({ CAKE_BUILD_MODE: "full" }, "/t").CAKE_BUILD_MODE).toBe("full");
  expect(temporaryStateEnv({ CAKE_ELECTRON_USER_DATA: "/mine" }, "/t")).not.toHaveProperty(
    "CAKE_ELECTRON_USER_DATA",
  );
  expect(
    temporaryStateEnv(
      { CAKE_ELECTRON_USER_DATA: "/mine", CAKE_HOME: "/home", PI_CODING_AGENT_DIR: "/pi" },
      "/t",
    ),
  ).toEqual({ CAKE_BUILD_MODE: "slim" });
});

it("runs in temporary state, says where it is, and removes it after exit or cancellation", async () => {
  const temporary = join(root, "tmp");
  const mine = join(root, "mine");
  await mkdir(temporary);
  await mkdir(mine);
  const unset = {
    TMPDIR: temporary,
    CAKE_ELECTRON_USER_DATA: "",
    CAKE_HOME: "",
    PI_CODING_AGENT_DIR: "",
  };
  for (const end of ["exit", "cancel"]) {
    const client = start(end, { temporaryState: unset });
    const { state } = await started(end);
    const [directory] = await readdir(temporary);
    expect(state).toEqual({
      CAKE_ELECTRON_USER_DATA: join(temporary, directory!, "user-data"),
      CAKE_HOME: join(temporary, directory!, "cake-home"),
      PI_CODING_AGENT_DIR: join(temporary, directory!, "pi"),
    });
    await mkdir(state.CAKE_HOME!);
    await writeFile(join(state.CAKE_HOME!, "file"), "");
    expect(client.stderr()).toContain(`CAKE_HOME=${state.CAKE_HOME}`);
    if (end === "exit") await release(end);
    else client.process.send({ cancel: true });
    await client.exit;
    expect(await readdir(temporary)).toEqual([]);
  }

  const explicit = start("explicit", {
    temporaryState: {
      ...unset,
      CAKE_ELECTRON_USER_DATA: mine,
      CAKE_HOME: mine,
      PI_CODING_AGENT_DIR: mine,
    },
  });
  expect((await started("explicit")).state).toEqual({
    CAKE_ELECTRON_USER_DATA: mine,
    CAKE_HOME: mine,
    PI_CODING_AGENT_DIR: mine,
  });
  await release("explicit");
  expect(await explicit.exit).toBe(0);
  expect(existsSync(mine)).toBe(true);
  expect(await readdir(temporary)).toEqual([]);
}, 30_000);

it("removes the files a run leaves in its directory, but not when it never started", async () => {
  const record = join(root, "record.json");
  const removeAfterRun = ["record.json"];
  for (const end of ["exit", "cancel"]) {
    const client = start(end, { removeAfterRun });
    await started(end);
    await writeFile(record, "");
    if (end === "exit") {
      const queued = start("queued", { removeAfterRun });
      await event(queued, "queued");
      queued.process.send({ cancel: true });
      await queued.exit;
      expect(existsSync(record)).toBe(true);
      await release(end);
    } else client.process.send({ cancel: true });
    await client.exit;
    expect(existsSync(record)).toBe(false);
  }
}, 30_000);

it("refuses a foreground launch that the user has not allowed", async () => {
  vi.stubEnv("CAKE_ELECTRON_FOREGROUND_TESTS", "");
  await expect(electron.launch({ foreground: true })).rejects.toThrow("Ask the user first");
});

it("starts the Electron binary directly only where the guard still applies", () => {
  const direct = globSync(["tests/{electron,integration}/**/*.ts", "scripts/**/*.{ts,mjs}"]).filter(
    // `pnpm start` takes the binary of the build it starts: `createRequire(path)("electron")`.
    (path) => /^import \w+ from "electron";$|\)\("electron"\)/m.test(readFileSync(path, "utf8")),
  );
  expect(direct.sort()).toEqual([
    "scripts/queued-electron.mjs",
    // `pnpm start`: a person opens the app.
    "scripts/start-snapshot.mjs",
    // A second Cake process, whose own entry installs the guard.
    "tests/electron/single-instance.smoke.spec.ts",
  ]);
});

it("rejects more Playwright workers than the run was admitted with", () => {
  vi.stubEnv("CAKE_ELECTRON_WORKERS", "2");
  // SAFETY: This rejection path reads only workers and throws before using the rest of FullConfig.
  expect(() => setup({ workers: 3 } as FullConfig)).toThrow("may use 2 worker(s), not 3");
});
