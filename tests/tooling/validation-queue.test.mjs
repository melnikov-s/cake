import assert from "node:assert/strict";
import { test } from "node:test";
import { fork, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  heavyState,
  mergeCheckState,
  sideQueuePath,
  sideQueueState,
  validationQueuePath,
  validationQueueState,
  setValidationQueueCapacity,
} from "../../scripts/validation-queue.mjs";
import {
  isHeavy,
  misplacedTests,
  validationCommands,
  validationLane,
  validationPriority,
} from "../../scripts/validation-run.mjs";
import { testWorkers } from "../../scripts/vitest-workers.ts";
import { electronQueueState, setElectronQueueCapacity } from "../../scripts/electron-run-queue.mjs";
import { writeWholeFile } from "../helpers/write-whole-file.ts";
import { identity, sameIdentity } from "../../scripts/electron-process-cleanup.mjs";
// The shared supervisor's low-level cleanup cases belong to this validation suite.
import "./electron-process-cleanup.test.mjs";

const clientPath = resolve("tests/fixtures/validation-queue-client.mjs");
const jobPath = resolve("tests/fixtures/validation-queue-job.mjs");
const runnerPath = resolve("scripts/validation-run.mjs");
const lockPath = resolve("scripts/checkout-lock.mjs");
const controlPath = resolve("scripts/validation-queue-control.mjs");
const workersPath = resolve("scripts/vitest-workers.ts");
/**
 * The last commit whose scripts know nothing of merge checks, and format, lint and typecheck in
 * one lane. Worktrees keep such copies.
 */
const olderScripts = "5ae5e832a";
// The merge queue may run this suite, but its fake jobs are not steps of that check.
delete process.env.CAKE_MERGE_CHECK;
const manifest = JSON.parse(readFileSync("package.json", "utf8"));

async function eventually(probe, message) {
  const deadline = Date.now() + 12_000;
  // test-time: watchdog — Bound observation of the validation queue in another process.
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    // test-time: process — Recheck externally written job markers without spinning.
    await delay(25);
  }
  assert.fail(message);
}
function fixture(t, { capacity = 1 } = {}) {
  const root = realpathSync(mkdtempSync("/tmp/cake-validation-test-"));
  const path = join(root, "queue.sqlite");
  // Saturate a single slot for semantics tests without adding more fake processes.
  // null leaves initialization to the callers, exercising the production default.
  if (capacity !== null) setValidationQueueCapacity(capacity, path);
  const clients = [];
  const registries = new Set();
  t.after(async () => {
    for (const client of clients)
      if (client.process.connected) client.process.send({ cancel: true });
    await Promise.all(clients.map((client) => client.exit));
    for (const registry of registries) {
      assert.equal(validationQueueState(registry).running, 0);
      await rm(registry, { force: true });
      for (const lane of ["typecheck", "tsc", "light", "focused", "captureBuild", "merge"]) {
        assert.equal(sideQueueState(lane, registry).running, 0);
        await rm(sideQueuePath(lane, registry), { force: true });
      }
    }
    await rm(root, { recursive: true, force: true });
  });
  const request = (name, options = {}) =>
    JSON.stringify({
      args: [jobPath, root, name, options.mode ?? "wait", ...(options.extra ?? [])],
      queuePath: path,
      cwd: root,
      label: name,
      ...options,
    });
  /** Runs a check command as Cake's merge queue does. Each string is one line of it. */
  const mergeCheck = (...lines) => {
    const child = spawn(
      "/bin/sh",
      ["-c", ["export CAKE_MERGE_CHECK=$$", "set -e", ...lines].join("\n")],
      { cwd: root, detached: true },
    );
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => (output += chunk));
    const exit = new Promise((done) =>
      child.once("exit", (code, signal) => done({ code, signal })),
    );
    const kill = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    };
    t.after(async () => {
      kill();
      await exit;
    });
    return { exit, kill, output: () => output };
  };
  /** The line of a check command that runs one fake job through the queue. */
  const step = (name, options) =>
    [process.execPath, clientPath, request(name, options)].map((part) => `'${part}'`).join(" ");
  const start = (name, options = {}) => {
    const child = fork(options.client ?? clientPath, [request(name, options)], {
      cwd: options.cwd ?? root,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const events = [];
    child.on("message", (event) => events.push(event));
    const exit = new Promise((done, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => done({ code, signal }));
    });
    const client = { process: child, events, exit, stdout: () => stdout, stderr: () => stderr };
    clients.push(client);
    return client;
  };
  const started = (name) =>
    eventually(
      () => {
        const file = join(root, `${name}.started`);
        return existsSync(file) && JSON.parse(readFileSync(file, "utf8"));
      },
      `${name} never started\n${clients.map((c) => c.stderr()).join("\n")}`,
    );
  const event = (client, type) =>
    eventually(
      () => client.events.find((e) => e.type === type),
      `Missing ${type}: ${client.stderr()}`,
    );
  const release = (name, code = 0) => writeWholeFile(join(root, `${name}.release`), String(code));
  const absent = (name) => assert.equal(existsSync(join(root, `${name}.started`)), false);
  const sql = (operation, registry = path) => {
    const db = new DatabaseSync(registry, { timeout: 5_000 });
    try {
      return operation(db);
    } finally {
      db.close();
    }
  };
  return {
    root,
    path,
    clients,
    registries,
    start,
    mergeCheck,
    step,
    started,
    event,
    release,
    absent,
    sql,
  };
}
function git(cwd, ...args) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function repo(root, name) {
  const cwd = join(root, name);
  const result = spawnSync("git", ["init", "-q", cwd], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  git(
    cwd,
    "-c",
    "user.name=Queue Test",
    "-c",
    "user.email=queue@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  return cwd;
}
/** A directory with the queue scripts of `olderScripts`, as in a worktree that was not rebased. */
function olderCheckout(root) {
  const older = join(root, "older");
  for (const directory of ["scripts", "tests/fixtures"])
    mkdirSync(join(older, directory), { recursive: true });
  for (const file of [
    "scripts/validation-queue.mjs",
    "scripts/electron-run-queue.mjs",
    "scripts/electron-process-cleanup.mjs",
    "tests/fixtures/validation-queue-client.mjs",
    "tests/fixtures/electron-queue-client.mjs",
  ])
    writeFileSync(join(older, file), `${git(".", "show", `${olderScripts}:${file}`)}\n`);
  return older;
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function success(client, code = 0) {
  assert.deepEqual(await client.exit, { code, signal: null }, client.stderr());
}

// These tests intentionally use independent processes and real Git worktrees:
// the process/registry boundary IS the behavior under test. All children are fake.
test(
  "first use shares eight slots across worktrees; a ninth waits until a slot releases",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t, { capacity: null });
    const first = repo(f.root, "repo");
    const second = join(f.root, "worktree");
    const third = join(f.root, "third-worktree");
    for (const cwd of [second, third])
      git(first, "worktree", "add", "--quiet", "--detach", cwd, "HEAD");
    const path = validationQueuePath(first);
    f.registries.add(path);
    assert.equal(validationQueuePath(second), path);
    assert.equal(validationQueuePath(third), path);
    // No caller initializes capacity first: concurrent first-use must be safe.
    const jobs = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name, index) => {
      const cwd = [first, second, third][index % 3];
      return { name, cwd, client: f.start(name, { cwd, queuePath: undefined }) };
    });
    for (const { name, cwd } of jobs) assert.equal((await f.started(name)).cwd, cwd);
    assert.deepEqual(validationQueueState(path), { capacity: 8, running: 8, queued: 0 });

    const last = f.start("last", { cwd: first, queuePath: undefined });
    await f.event(last, "queued");
    f.absent("last");
    assert.deepEqual(validationQueueState(path), { capacity: 8, running: 8, queued: 1 });
    await eventually(
      () => /position 1 \(8\/8 running\); Ctrl-C cancels/.test(last.stderr()),
      "Waiting caller never reported the updated queue position",
    );
    f.release("b");
    await success(jobs[1].client);
    assert.equal((await f.started("last")).cwd, first);
    assert.deepEqual(validationQueueState(path), { capacity: 8, running: 8, queued: 0 });
    for (const { name } of jobs) f.release(name);
    f.release("last");
    await Promise.all([...jobs.map(({ client }) => client), last].map((client) => success(client)));
    assert.deepEqual(validationQueueState(path), { capacity: 8, running: 0, queued: 0 });
  },
);

test(
  "a fourth heavy job waits for one of three places while smaller jobs pass it",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t, { capacity: null });
    const heavy = { heavy: true, priority: 2 };
    const clients = {};
    for (const name of ["heavy-1", "heavy-2", "heavy-3"]) {
      clients[name] = f.start(name, heavy);
      await f.started(name);
    }
    clients["heavy-4"] = f.start("heavy-4", heavy);
    await f.event(clients["heavy-4"], "queued");
    assert.match(clients["heavy-4"].stderr(), /position 1 \(3\/8 running, 3\/3 heavy\)/);
    // Later and less urgent, but it takes none of the three.
    clients.small = f.start("small", { priority: 2 });
    await f.started("small");
    f.absent("heavy-4");
    assert.deepEqual(validationQueueState(f.path), { capacity: 8, running: 4, queued: 1 });
    assert.deepEqual(heavyState(f.path), { capacity: 3, running: 3, queued: 1 });

    // A canceled one leaves the line, and a crashed one gives its place back.
    clients.canceled = f.start("canceled", heavy);
    await f.event(clients.canceled, "queued");
    clients.canceled.process.send({ cancel: true });
    await success(clients.canceled, 130);
    clients["heavy-1"].process.kill("SIGKILL");
    await f.started("heavy-4");
    assert.deepEqual(heavyState(f.path), { capacity: 3, running: 3, queued: 0 });
    for (const name of ["heavy-2", "heavy-3", "heavy-4", "small"]) {
      f.release(name);
      await success(clients[name]);
    }
    assert.equal(f.sql((db) => db.prepare("SELECT count(*) AS n FROM heavy_requests").get()).n, 0);
  },
);

test(
  "fast queued work overtakes full work without preempting the running child",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const a = f.start("a");
    const running = await f.started("a");
    const heavy = f.start("heavy", { priority: 2 });
    await f.event(heavy, "queued");
    const fast = f.start("fast", { priority: 0 });
    await f.event(fast, "queued");
    assert.equal(alive(running.pid), true);
    f.absent("fast");
    f.absent("heavy");
    f.release("a");
    await success(a);
    await f.started("fast");
    f.absent("heavy");
    f.release("fast");
    await success(fast);
    await f.started("heavy");
    f.release("heavy");
    await success(heavy);
  },
);

test(
  "aging lets an old expensive ticket beat newly arriving fast work",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const a = f.start("a");
    await f.started("a");
    const heavy = f.start("heavy", { priority: 2 });
    const ticket = await f.event(heavy, "queued");
    // Advance this ticket's arrival by 61s, rather than sleeping for a minute.
    f.sql((db) =>
      db
        .prepare("UPDATE validation_waiting SET sort_key = sort_key - 61000 WHERE request_id = ?")
        .run(ticket.id),
    );
    const fast = f.start("fast", { priority: 0 });
    await f.event(fast, "queued");
    f.release("a");
    await success(a);
    await f.started("heavy");
    f.absent("fast");
    f.release("heavy");
    await success(heavy);
    await f.started("fast");
    f.release("fast");
    await success(fast);
  },
);

test(
  "queued cancellation removes its ticket without launching; the next request advances",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const a = f.start("a");
    await f.started("a");
    const canceled = f.start("canceled");
    await f.event(canceled, "queued");
    canceled.process.send({ cancel: true });
    await success(canceled, 130);
    f.absent("canceled");
    const next = f.start("next");
    await f.event(next, "queued");
    f.release("a");
    await success(a);
    await f.started("next");
    f.release("next");
    await success(next);
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 0, queued: 0 });
  },
);

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
]) {
  test(
    `${signal} reaches the running child and descendants before releasing capacity`,
    { timeout: 30_000 },
    async (t) => {
      const f = fixture(t);
      const a = f.start("a", { mode: "tree" });
      const parent = await f.started("a");
      const child = await f.started("a-descendant");
      const next = f.start("next");
      await f.event(next, "queued");
      a.process.kill(signal);
      await success(a, code);
      await f.started("next");
      assert.equal(alive(parent.pid), false);
      assert.equal(alive(child.pid), false);
      assert.equal(readFileSync(join(f.root, "a.signal"), "utf8"), signal);
      assert.equal(readFileSync(join(f.root, "a-descendant.signal"), "utf8"), signal);
      f.release("next");
      await success(next);
    },
  );
}

for (const target of ["caller", "supervisor"]) {
  test(
    `SIGKILL of ${target} recovers stale ownership without overlap`,
    { timeout: 30_000 },
    async (t) => {
      const f = fixture(t);
      const crashed = f.start("crashed", { mode: "tree" });
      const parent = await f.started("crashed");
      const child = await f.started("crashed-descendant");
      const next = f.start("next");
      await f.event(next, "queued");
      if (target === "caller") crashed.process.kill("SIGKILL");
      else
        process.kill(
          Number(
            f.sql((db) =>
              db
                .prepare("SELECT owner FROM requests JOIN admissions ON requests.id = request_id")
                .get(),
            ).owner,
          ),
          "SIGKILL",
        );
      await crashed.exit;
      await f.started("next");
      assert.equal(alive(parent.pid), false);
      assert.equal(alive(child.pid), false);
      f.release("next");
      await success(next);
      assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 0, queued: 0 });
    },
  );
}

for (const crash of [false, true]) {
  test(
    `nested detached Electron-tooling groups finish cleanup before the validation lane releases (crash=${crash})`,
    { timeout: 30_000 },
    async (t) => {
      const f = fixture(t);
      const outer = f.start("outer", {
        mode: "nested-electron",
        extra: [join(f.root, "electron.sqlite")],
      });
      const parent = await f.started("outer-electron");
      const child = await f.started("outer-electron-descendant");
      const next = f.start("next");
      await f.event(next, "queued");
      assert.ok(f.sql((db) => db.prepare("SELECT count(*) AS n FROM electron_groups").get()).n > 0);
      if (crash)
        process.kill(
          Number(
            f.sql((db) =>
              db
                .prepare("SELECT owner FROM requests JOIN admissions ON requests.id = request_id")
                .get(),
            ).owner,
          ),
          "SIGKILL",
        );
      else outer.process.kill("SIGTERM");
      await outer.exit;
      await f.started("next");
      assert.equal(alive(parent.pid), false);
      assert.equal(alive(child.pid), false);
      f.release("next");
      await success(next);
    },
  );
}

test(
  "format and lint start while typechecks run and the main lane is full; a third waits for a light slot",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const tests = f.start("tests", { priority: 2 });
    const typecheck = f.start("typecheck", { lane: "typecheck" });
    await f.started("tests");
    await f.started("typecheck");
    const second = f.start("second-typecheck", { lane: "typecheck" });
    await f.started("second-typecheck");
    const waitingTypecheck = f.start("waiting-typecheck", { lane: "typecheck" });
    await f.event(waitingTypecheck, "queued");
    assert.match(waitingTypecheck.stderr(), /position 1 \(2\/2 typecheck running\)/);

    const format = f.start("format", { lane: "light", priority: 0 });
    const lint = f.start("lint", { lane: "light", priority: 0 });
    await f.started("format");
    await f.started("lint");
    for (const client of [format, lint]) assert.doesNotMatch(client.stderr(), /queued/);
    const knip = f.start("knip", { lane: "light" });
    await f.event(knip, "queued");
    assert.match(knip.stderr(), /position 1 \(2\/2 light running\)/);
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 0 });
    assert.deepEqual(sideQueueState("typecheck", f.path), { capacity: 2, running: 2, queued: 1 });
    assert.deepEqual(sideQueueState("light", f.path), { capacity: 2, running: 2, queued: 1 });

    // A free slot of another lane is not theirs to take.
    f.release("tests");
    await success(tests);
    f.release("typecheck");
    await success(typecheck);
    await f.started("waiting-typecheck");
    // test-time: measurement — Check a queued light job cannot cut ahead of a running typecheck.
    await delay(1_000);
    f.absent("knip");
    f.release("format");
    await success(format);
    await f.started("knip");
    for (const [name, client] of Object.entries({
      lint,
      knip,
      "second-typecheck": second,
      "waiting-typecheck": waitingTypecheck,
    })) {
      f.release(name);
      await success(client);
    }
  },
);

test(
  "`tsc` runs once at a time, also in older scripts, and a current typecheck beside it",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const client = join(olderCheckout(f.root), "tests/fixtures/validation-queue-client.mjs");
    // The older scripts call this lane "quick" and also format and lint in it.
    const older = (name) => f.start(name, { client, lane: "quick" });
    const current = (name) => f.start(name, { lane: "tsc" });
    const jobs = { "old-1": older("old-1") };
    await f.started("old-1");
    jobs["new-1"] = current("new-1");
    await f.event(jobs["new-1"], "queued");
    jobs["old-2"] = older("old-2");
    await f.event(jobs["old-2"], "queued");
    jobs["new-2"] = current("new-2");
    await f.event(jobs["new-2"], "queued");
    for (const lane of ["typecheck", "light"]) {
      const beside = f.start(lane, { lane });
      await f.started(lane);
      f.release(lane);
      await success(beside);
    }

    const order = Object.keys(jobs);
    for (const [index, name] of order.entries()) {
      await f.started(name);
      // test-time: measurement — Catch jobs starting out of order across the process scheduler's wake cycle.
      await delay(1_000);
      for (const later of order.slice(index + 1)) f.absent(later);
      assert.equal(sideQueueState("tsc", f.path).running, 1);
      f.release(name);
      await success(jobs[name]);
    }
  },
);

test(
  "two focused test runs go beside full main and typecheck lanes; a third waits, unless the main lane has room; each reports its times",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture(t);
    const suite = f.start("suite", { priority: 2 });
    const typecheck = f.start("typecheck", { lane: "typecheck" });
    await f.started("suite");
    await f.started("typecheck");
    const waiting = f.start("waiting-suite", { priority: 2 });
    await f.event(waiting, "queued");

    const first = f.start("first", { lane: "focused" });
    const second = f.start("second", { lane: "focused" });
    await f.started("first");
    await f.started("second");
    const third = f.start("third", { lane: "focused" });
    await f.event(third, "queued");
    assert.match(third.stderr(), /position 1 \(2\/2 focused running\)/);
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 1 });

    waiting.process.send({ cancel: true });
    await success(waiting, 130);
    assert.match(waiting.stderr(), /released #\d+: waited \d+s, never ran/);
    f.release("first");
    await success(first);
    assert.match(first.stderr(), /released #\d+: waited \d+s, ran \d+s/);
    await f.started("third");
    f.release("suite");
    await success(suite);
    // The main lane is free now, so a further one goes there instead of waiting.
    const fourth = f.start("fourth", { lane: "focused" });
    await f.started("fourth");
    assert.equal(validationQueueState(f.path).running, 1);
    for (const [name, client] of Object.entries({ second, third, fourth, typecheck })) {
      f.release(name);
      await success(client);
    }
  },
);

test(
  "screenshots start at once while the main lane is full, and only a third build waits",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture(t);
    const cwd = repo(f.root, "repo");
    const path = validationQueuePath(cwd);
    f.registries.add(path);
    setValidationQueueCapacity(1, path);
    // Stands in for the harness, which `visual:capture` runs from the current checkout.
    mkdirSync(join(cwd, "scripts/visual-capture"), { recursive: true });
    writeFileSync(
      join(cwd, "scripts/visual-capture/run.mjs"),
      `process.argv.splice(2, 1, ${JSON.stringify(f.root)}, process.argv[2]);
      process.argv.length = 4;
      await import(${JSON.stringify(jobPath)});`,
    );
    const suite = f.start("suite", { cwd, queuePath: path, priority: 2 });
    await f.started("suite");
    const waiting = f.start("waiting", { cwd, queuePath: path, priority: 0 });
    await f.event(waiting, "queued");

    const capture = (name, env = {}) => {
      const child = spawn(process.execPath, [runnerPath, "visual:capture", name], {
        cwd,
        env: { ...process.env, ...env },
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      const exit = new Promise((done) => child.once("exit", (code) => done(code)));
      t.after(async () => {
        child.kill();
        await exit;
      });
      return { exit, stderr: () => stderr };
    };
    const shots = ["shot-1", "shot-2", "shot-3", "shot-4"];
    const captures = shots.map((name) => capture(name));
    for (const name of [...shots]) await f.started(name);
    assert.deepEqual(validationQueueState(path), { capacity: 1, running: 1, queued: 1 });
    for (const name of shots) f.release(name);
    for (const { exit, stderr } of captures) {
      assert.equal(await exit, 0, stderr());
      assert.doesNotMatch(stderr(), /queued/);
    }
    // One that compiles Swift takes a main slot.
    const full = capture("full", { CAKE_BUILD_MODE: "full" });
    await eventually(() => /queued #\d+ pnpm visual:capture/.test(full.stderr()), full.stderr());
    f.absent("full");

    const builds = ["build-1", "build-2", "build-3"];
    const clients = [];
    for (const name of builds) {
      clients.push(f.start(name, { cwd, queuePath: path, lane: "captureBuild" }));
      await f.event(clients.at(-1), name === "build-3" ? "queued" : "running");
    }
    assert.match(clients[2].stderr(), /position 1 \(2\/2 captureBuild running\)/);
    f.release("build-1");
    await f.started("build-3");
    for (const name of builds) f.release(name);
    for (const client of clients) await success(client);
    f.release("suite");
    await success(suite);
    for (const name of ["waiting", "full"]) {
      await f.started(name);
      f.release(name);
    }
    await success(waiting);
    assert.equal(await full.exit, 0);
  },
);

test(
  "a checkout's build has one writer or several readers; a dead holder and a child don't block",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const first = repo(f.root, "first");
    const second = join(f.root, "second");
    git(first, "worktree", "add", "-q", "--detach", second);
    const hold = (name, cwd, shared, child = "") => {
      const holder = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { lockCheckout } from ${JSON.stringify(lockPath)};
          await lockCheckout("out", { shared: ${shared} });
          ${child}
          await import(${JSON.stringify(jobPath)});`,
          "script",
          f.root,
          name,
        ],
        { cwd },
      );
      let stderr = "";
      holder.stderr.on("data", (chunk) => (stderr += chunk));
      const exit = new Promise((done) => holder.once("exit", done));
      t.after(async () => {
        holder.kill("SIGKILL");
        await exit;
      });
      return { holder, exit, waiting: () => /waiting: another command/.test(stderr) };
    };
    const reader = hold("reader", first, true);
    hold("reader-2", first, true);
    await f.started("reader");
    await f.started("reader-2");
    const writer = hold("writer", first, false);
    await eventually(writer.waiting, "The writer never waited");
    f.absent("writer");
    // Another worktree has its own build.
    hold("elsewhere", second, false);
    await f.started("elsewhere");
    f.release("reader");
    await reader.exit;
    // test-time: measurement — Check the writer cannot run while the second reader still holds its lease.
    await delay(600);
    f.absent("writer");
    f.release("reader-2");
    await f.started("writer");
    const next = hold(
      "next",
      first,
      false,
      `const { spawnSync } = await import("node:child_process");
      const nested = spawnSync(process.execPath, ["--input-type=module", "-e",
        'import { lockCheckout } from ${JSON.stringify(lockPath)}; await lockCheckout("out");'],
        { timeout: 10_000 });
      if (nested.status !== 0) process.exit(1);`,
    );
    await eventually(next.waiting, "The next writer never waited");
    writer.holder.kill("SIGKILL");
    await f.started("next");
    f.release("next");
    assert.equal(await next.exit, 0);
  },
);

test(
  "typechecks cancel while queued and while running without touching the main lane",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const tests = f.start("tests");
    await f.started("tests");
    const running = f.start("running", { lane: "tsc", mode: "tree" });
    const parent = await f.started("running");
    const child = await f.started("running-descendant");
    const canceled = f.start("canceled", { lane: "tsc" });
    await f.event(canceled, "queued");
    const next = f.start("next", { lane: "tsc" });
    await f.event(next, "queued");
    canceled.process.send({ cancel: true });
    await success(canceled, 130);
    assert.deepEqual(sideQueueState("tsc", f.path), { capacity: 1, running: 1, queued: 1 });
    running.process.kill("SIGTERM");
    await success(running, 143);
    await f.started("next");
    f.absent("canceled");
    assert.equal(alive(parent.pid), false);
    assert.equal(alive(child.pid), false);
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 0 });
    f.release("next");
    await success(next);
    f.release("tests");
    await success(tests);
  },
);

test(
  "a crashed typecheck frees its slot after its processes exit",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const crashed = f.start("crashed", { lane: "tsc", mode: "tree" });
    const parent = await f.started("crashed");
    const child = await f.started("crashed-descendant");
    const next = f.start("next", { lane: "tsc" });
    await f.event(next, "queued");
    const { owner } = f.sql(
      (db) =>
        db.prepare("SELECT owner FROM requests JOIN admissions ON requests.id = request_id").get(),
      sideQueuePath("tsc", f.path),
    );
    process.kill(Number(owner), "SIGKILL");
    await crashed.exit;
    await f.started("next");
    assert.equal(alive(parent.pid), false);
    assert.equal(alive(child.pid), false);
    f.release("next");
    await success(next);
  },
);

test(
  "jobs from a worktree with older scripts keep their slots and order beside the light lane",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    validationQueueState(f.path);
    // The statements scripts without a quick lane run: every check, quick or
    // not, takes a ticket in the main registry. This process owns both tickets.
    const ticket = (sortKey) =>
      f.sql((db) => {
        const id = Number(
          db
            .prepare("INSERT INTO requests(owner, identity) VALUES (?, ?)")
            .run(process.pid, identity(process.pid)).lastInsertRowid,
        );
        db.prepare("INSERT INTO validation_waiting(request_id, sort_key) VALUES (?, ?)").run(
          id,
          sortKey,
        );
        return id;
      });
    const admit = (id) =>
      f.sql((db) => db.prepare("INSERT INTO admissions(request_id) VALUES (?)").run(id));
    const finish = (id) =>
      f.sql((db) => {
        for (const table of ["validation_waiting", "admissions"])
          db.prepare(`DELETE FROM ${table} WHERE request_id = ?`).run(id);
        db.prepare("DELETE FROM requests WHERE id = ?").run(id);
      });
    const olderTests = ticket(0);
    admit(olderTests);
    const olderTypecheck = ticket(1);

    const lint = f.start("lint", { lane: "light" });
    await f.started("lint");
    const tests = f.start("tests", { priority: 2 });
    await f.event(tests, "queued");
    // What an older `validation:queue status` reads: its own lane, no light jobs.
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 2 });

    finish(olderTests);
    // test-time: measurement — Check pending tests do not jump the queue during the older job's handoff.
    await delay(1_000);
    f.absent("tests");
    admit(olderTypecheck);
    finish(olderTypecheck);
    await f.started("tests");
    for (const [name, client] of [
      ["lint", lint],
      ["tests", tests],
    ]) {
      f.release(name);
      await success(client);
    }
  },
);

test(
  "a merge check starts each step at once and leaves sessions one heavy place less until it ends",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture(t, { capacity: null });
    const sessions = {};
    for (const name of ["a", "b", "c"]) {
      sessions[name] = f.start(name, { heavy: true });
      await f.started(name);
    }
    for (const name of ["d", "e"]) {
      sessions[name] = f.start(name, { heavy: true, priority: 0 });
      await f.event(sessions[name], "queued");
    }
    const workers = `'${process.execPath}' --input-type=module -e 'import { testWorkers } from "${workersPath}";
      console.log("workers", testWorkers(2, { ci: false, queuePath: "${f.path}" }));'`;
    const check = f.mergeCheck(
      f.step("tests", { priority: 2 }),
      `while [ ! -e "${f.root}/between.release" ]; do sleep 0.05; done`,
      workers,
      f.step("named-tests", { lane: "focused" }),
    );
    // Every heavy place is taken and two sessions wait, but the check does not.
    await f.started("tests");
    assert.deepEqual(validationQueueState(f.path), { capacity: 8, running: 4, queued: 2 });
    assert.deepEqual(mergeCheckState(f.path), { holdsPlace: true });
    for (const name of ["a", "b", "c"]) assert.equal(sessions[name].process.exitCode, null);

    f.release("a");
    await success(sessions.a);
    await eventually(
      () =>
        /position 1 \(3\/8 running, 3\/3 heavy, one for a merge check\)/.test(sessions.d.stderr()),
      `The wait was not explained: ${sessions.d.stderr()}`,
    );
    // test-time: measurement — Observe process admission through a lane handoff while the next job is blocked.
    await delay(1_000);
    f.absent("d");
    f.release("b");
    await success(sessions.b);
    await f.started("d");
    // Two sessions run now, which is all that they have. That stays so between two steps.
    f.release("tests");
    await eventually(
      () => sideQueueState("merge", f.path).running === 0,
      `The first step never ended: ${check.output()}`,
    );
    // test-time: measurement — Check that the next process stays queued while another job has priority.
    await delay(1_000);
    f.absent("e");
    assert.deepEqual(mergeCheckState(f.path), { holdsPlace: true });
    f.release("between");
    await f.started("named-tests");
    assert.match(check.output(), /workers 3/);
    assert.doesNotMatch(check.output(), /queued/);
    assert.deepEqual(validationQueueState(f.path), { capacity: 8, running: 3, queued: 1 });
    f.absent("e");

    f.release("named-tests");
    assert.deepEqual(await check.exit, { code: 0, signal: null }, check.output());
    await f.started("e");
    assert.deepEqual(validationQueueState(f.path), { capacity: 8, running: 3, queued: 0 });
    assert.deepEqual(mergeCheckState(f.path), { holdsPlace: false });
    for (const name of ["c", "d", "e"]) {
      f.release(name);
      await success(sessions[name]);
    }
  },
);

test(
  "a merge check's typecheck waits for one running typecheck at most, and its other steps for none",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const running = f.start("running", { lane: "typecheck" });
    await f.started("running");
    const beside = f.start("beside", { lane: "typecheck" });
    await f.started("beside");
    const waiting = f.start("waiting", { lane: "typecheck", priority: 0 });
    await f.event(waiting, "queued");
    const check = f.mergeCheck(
      f.step("lint", { lane: "light" }),
      f.step("types", { lane: "typecheck" }),
    );
    await f.started("lint");
    assert.doesNotMatch(check.output(), /queued/);
    f.release("lint");
    await eventually(
      () => /queued #\d+ types, position 1 \(2\/2 typecheck running\)/.test(check.output()),
      `The typecheck was not first in line: ${check.output()}`,
    );
    f.absent("types");
    f.release("running");
    await success(running);
    await f.started("types");
    f.absent("waiting");
    f.release("types");
    assert.deepEqual(await check.exit, { code: 0, signal: null }, check.output());
    await f.started("waiting");
    f.release("waiting");
    await success(waiting);
    f.release("beside");
    await success(beside);
  },
);

test(
  "a killed merge check gives its place back and leaves nothing running",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t, { capacity: 2 });
    const session = f.start("session");
    await f.started("session");
    const check = f.mergeCheck(f.step("tests", { mode: "tree" }), f.step("never"));
    const step = await f.started("tests");
    const descendant = await f.started("tests-descendant");
    const waiting = f.start("waiting");
    await f.event(waiting, "queued");
    f.absent("waiting");
    // What Cake does to a check that it stops, and what remains if both crash.
    check.kill();
    await check.exit;
    await f.started("waiting");
    await eventually(
      () => !alive(step.pid) && !alive(descendant.pid),
      "The step outlived its check",
    );
    f.absent("never");
    await eventually(
      () => sideQueueState("merge", f.path).running === 0,
      "The step's own admission outlived its check",
    );
    assert.equal(mergeCheckState(f.path).holdsPlace, false);
    for (const [name, client] of Object.entries({ session, waiting })) {
      f.release(name);
      await success(client);
    }
  },
);

test(
  "the mark of a merge check does nothing outside that check",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const running = f.start("running");
    await f.started("running");
    // Another live process, as when the variable was copied or something outlived the check.
    process.env.CAKE_MERGE_CHECK = String(running.process.pid);
    t.after(() => delete process.env.CAKE_MERGE_CHECK);
    const copied = f.start("copied");
    delete process.env.CAKE_MERGE_CHECK;
    await f.event(copied, "queued");
    f.absent("copied");
    assert.deepEqual(mergeCheckState(f.path), { holdsPlace: false });
    f.release("running");
    await success(running);
    await f.started("copied");
    f.release("copied");
    await success(copied);
  },
);

test(
  "older scripts beside a merge check leave it its place and take it back when it is gone",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture(t, { capacity: 3 });
    const older = olderCheckout(f.root);
    const client = join(older, "tests/fixtures/validation-queue-client.mjs");
    const names = ["old-1", "old-2", "old-3", "old-4"];
    const sessions = {};
    for (const name of names) {
      sessions[name] = f.start(name, { client });
      await f.event(sessions[name], name === "old-4" ? "queued" : "running");
    }
    const electron = join(f.root, "electron.sqlite");
    const check = f.mergeCheck(
      f.step("tests"),
      f.step("e2e", { mode: "nested-electron", extra: [electron] }),
    );
    await f.started("tests");
    f.release("old-1");
    await success(sessions["old-1"]);
    // test-time: measurement — Catch a blocked fourth session starting as the oldest process exits.
    await delay(1_500);
    f.absent("old-4");
    f.release("old-2");
    await success(sessions["old-2"]);
    await f.started("old-4");

    // In the Electron queue the check waits for a free place, but not behind older scripts.
    setElectronQueueCapacity(1, electron);
    const launch = (name) =>
      f.start(name, {
        client: join(older, "tests/fixtures/electron-queue-client.mjs"),
        command: process.execPath,
        queuePath: electron,
        timeoutMs: 60_000,
      });
    const open = launch("open");
    await f.started("open");
    const next = launch("next");
    await f.event(next, "queued");
    f.release("tests");
    await eventually(
      () => electronQueueState(electron).queued === 2,
      `The check never asked for an application: ${check.output()}`,
    );
    f.release("open");
    await success(open);
    await f.started("e2e-electron");
    f.absent("next");
    f.release("e2e-electron");
    await f.started("next");
    f.release("next");
    await success(next);
    assert.deepEqual(await check.exit, { code: 0, signal: null }, check.output());

    // Only older scripts wait now, so they find the place themselves.
    const last = f.start("old-5", { client });
    await f.started("old-5");
    f.release("old-5");
    await success(last);
    for (const name of ["old-3", "old-4"]) {
      f.release(name);
      await success(sessions[name]);
    }
  },
);

for (const [outer, inner] of [
  ["main", "light"],
  ["light", "main"],
  ["main", "typecheck"],
  ["typecheck", "main"],
  ["main", "focused"],
  ["focused", "main"],
  ["main", "captureBuild"],
]) {
  test(
    `a ${inner} command nested in a ${outer} job reuses that job's slot`,
    { timeout: 30_000 },
    async (t) => {
      const f = fixture(t);
      const job = f.start("outer", { lane: outer, mode: "nested", extra: [f.path, inner] });
      await f.started("outer-nested");
      const running = (lane) =>
        (lane === "main" ? validationQueueState(f.path) : sideQueueState(lane, f.path)).running;
      assert.equal(running(outer), 1);
      assert.equal(running(inner), 0);
      f.release("outer-nested");
      await success(job);
    },
  );
}

test("typechecks and light checks have their own lanes; tests, builds and watchers use neither", () => {
  const inLane = (lane) =>
    Object.keys(validationCommands).filter((name) => validationLane(name, []) === lane);
  assert.deepEqual(inLane("typecheck"), ["typecheck"]);
  assert.deepEqual(inLane("light"), [
    "format",
    "format:check",
    "lint",
    "lint:electron-specs",
    "lint:knip",
    "lint:oxlint",
    "lint:anti-slop:audit",
  ]);
  for (const tool of ["oxfmt", "oxlint", "knip"])
    assert.equal(validationLane("--", [tool, "AGENTS.md"]), "light");
  assert.equal(validationLane("--", ["tsc", "--noEmit"]), "tsc");
  assert.equal(validationLane("typecheck", ["--compare"]), "tsc");
  assert.equal(validationLane("test:affected", []), "main");
  assert.equal(validationLane("test:affected", ["--list"]), "light");
  assert.equal(validationLane("test:merge", ["e2e"]), "main");
  assert.equal(validationLane("test:merge", ["e2e", "--list"]), "light");
  assert.equal(validationLane("--", ["vitest", "run"]), "main");
  assert.equal(validationLane("--", ["tsc", "--noEmit", "--watch"]), "main");
  assert.equal(validationLane("typecheck", ["--watch"]), "main");
});

test("a command that includes a typecheck leaves it to the typecheck lane and holds no lock meanwhile", () => {
  const combined = Object.entries(validationCommands).filter(([, { steps }]) =>
    steps.some((step) => step.join(" ") === "pnpm typecheck"),
  );
  assert.deepEqual(
    combined.map(([name]) => name),
    ["check:merge", "check:main"],
  );
  // `pnpm check` runs one only if TypeScript changed.
  assert.equal(validationLane("check", []), undefined);
  assert.equal(validationCommands.check.out, undefined);
  for (const [name, { out, steps }] of combined) {
    assert.equal(validationLane(name, []), undefined, name);
    // A build lock held while a step waits could block the job that has the slot.
    assert.equal(out, undefined, name);
    for (const [command, script] of steps) {
      assert.equal(command, "pnpm");
      assert.ok(validationLane(script, []), script);
    }
  }
});

test("a screenshot has no lane, unless it compiles Swift; listing starts nothing", () => {
  for (const args of [
    ["home", "--state", "hover"],
    ["home", "--no-build"],
    ["--list"],
    ["--help"],
    // Mistakes, which the command reports at once.
    [],
    ["home", "--unknown", "x"],
  ])
    assert.equal(validationLane("visual:capture", args, {}), undefined, args.join(" "));
  const full = { CAKE_BUILD_MODE: "full" };
  assert.equal(validationLane("visual:capture", ["home"], full), "main");
  assert.equal(validationLane("visual:capture", ["home", "--no-build"], full), undefined);
  assert.equal(validationLane("visual:capture", ["--list"], full), undefined);
  assert.equal(validationLane("test:electron:run", ["--list"]), "light");
  // This one builds first.
  assert.equal(validationLane("test:electron", ["--list"]), "main");
});

test("only a run that names a few existing test files uses the focused lane", () => {
  const file = "tests/app/electron-run-queue.test.ts";
  const other = "tests/app/affected-tests.test.ts";
  const integration = "tests/integration/application-storage.test.ts";
  const workflow = "tests/app/renderer/project-todos-workflow.test.tsx";
  for (const [name, args] of [
    ["test", [file]],
    ["test", Array(20).fill(file)],
    ["test", Array(5).fill(workflow)],
    ["test", [...Array(4).fill("tests/full-app/harness.test.ts"), ...Array(4).fill(file)]],
    ["test:integration", Array(5).fill(integration)],
    ["test", [`${file}:12`, other, "--reporter=default"]],
    ["test", ["-t", "specific case", file, "--maxWorkers", "1"]],
    ["test:integration", [integration]],
    ["--", ["vitest", "run", file]],
    ["--", ["vitest", "run", "--config", "vitest.integration.config.ts", integration]],
  ])
    assert.equal(validationLane(name, args), "focused", args.join(" "));
  for (const [name, args] of [
    ["test", []],
    ["test", ["-t", "specific case"]],
    ["test", ["tests/app/renderer"]],
    ["test", [file, "tests/app/renderer"]],
    // Not a path, so Vitest would run every file whose name contains it.
    ["test", ["queue.test.ts"]],
    ["test", Array(21).fill(file)],
    ["test", Array(6).fill(workflow)],
    ["test:integration", Array(6).fill(integration)],
    ["test", [...Array(5).fill("tests/full-app/harness.test.ts"), file]],
    ["test", [file, "--watch"]],
    ["test", [file, "--coverage.enabled"]],
    ["test:affected", [file]],
    ["test:electron:run", [file]],
    ["--", ["vitest", file]],
    ["--", ["node", file]],
  ])
    assert.equal(validationLane(name, args), "main", args.join(" "));
});

test("a named test file that the command does not include stops the run and names the right command", () => {
  const unit = "tests/app/electron-run-queue.test.ts";
  const integration = "tests/integration/application-storage.test.ts";
  const run = (...args) =>
    spawnSync(process.execPath, [runnerPath, ...args], { encoding: "utf8", timeout: 20_000 });
  for (const [args, expected] of [
    [["test", unit, integration], `  pnpm test:integration ${integration}\n`],
    [["test", `./${integration}:12`, unit], `  pnpm test:integration ${integration}\n`],
    [["test", unit, "tests/integration"], "  pnpm test:integration tests/integration\n"],
    [["test:integration", integration, unit], `  pnpm test ${unit}\n`],
    [["--", "vitest", "run", unit, integration], `  pnpm test:integration ${integration}\n`],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(expected), result.stderr);
    assert.doesNotMatch(result.stderr, /queued|running #/);
  }
  for (const [name, args] of [
    ["test", [unit]],
    ["test", ["tests"]],
    ["test", ["queue"]],
    ["test", ["-t", integration, unit]],
    ["test:integration", [integration]],
    ["--", ["vitest", "run", "--config", "vitest.integration.config.ts", integration]],
    ["--", ["oxfmt", integration]],
  ])
    assert.equal(misplacedTests(name, args), undefined, args.join(" "));
});

test("lint and format checks ignore the workspaces that integration tests create in the checkout", () => {
  // Knip and Oxfmt read .gitignore, so a check that runs beside these tests skips their files.
  const workspaces = globSync("tests/integration/**/*.ts").flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/mkdtemp\(\s*join\([^"]*"(\.[^"]+)"/g)].map(
      ([, prefix]) => `${prefix}a1B2c3/restart-check.mjs`,
    ),
  );
  assert.ok(workspaces.some((path) => path.startsWith(".restart-node-test-")));
  for (const path of new Set(workspaces))
    assert.equal(spawnSync("git", ["check-ignore", "-q", path]).status, 0, path);
});

test(
  "a waiter whose ticket disappears joins again in its old place and runs",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const a = f.start("a");
    await f.started("a");
    const waiter = f.start("waiter");
    const ticket = await f.event(waiter, "queued");
    const later = f.start("later");
    await f.event(later, "queued");
    f.sql((db) => {
      db.prepare("DELETE FROM requests WHERE id = ?").run(ticket.id);
      db.prepare("DELETE FROM validation_waiting WHERE request_id = ?").run(ticket.id);
    });
    await eventually(
      () => waiter.stderr().includes(`ticket #${ticket.id} was removed while waiting`),
      `The waiter never joined again: ${waiter.stderr()}`,
    );
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 2 });
    f.release("a");
    await success(a);
    await f.started("waiter");
    f.absent("later");
    f.release("waiter");
    await success(waiter);
    await f.started("later");
    f.release("later");
    await success(later);
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 0, queued: 0 });
  },
);

test(
  "a queue check in another language and time zone keeps the ticket of a live waiter",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const cwd = repo(f.root, "repo");
    const path = validationQueuePath(cwd);
    f.registries.add(path);
    setValidationQueueCapacity(1, path);
    const a = f.start("a", { cwd, queuePath: undefined });
    await f.started("a");
    const waiter = f.start("waiter", { cwd, queuePath: undefined });
    await f.event(waiter, "queued");
    for (const env of [
      { LC_ALL: "C", TZ: "UTC" },
      { LC_ALL: "de_DE.UTF-8", TZ: "Asia/Kolkata" },
    ]) {
      const result = spawnSync(process.execPath, [controlPath, "status"], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, ...env },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).queued, 1);
    }
    f.release("a");
    await success(a);
    await f.started("waiter");
    f.release("waiter");
    await success(waiter);
    assert.doesNotMatch(waiter.stderr(), /was removed while waiting/);
  },
);

test("an owner whose process number now belongs to another process is still stale", () => {
  assert.equal(sameIdentity("Mon Dec 28 10:58:59 2026", "Mo. 28 Dez. 16:28:59 2026"), true);
  assert.equal(sameIdentity("Mon Dec 28 10:58:59 2026", "Mon Dec 28 10:58:58 2026"), false);
  assert.equal(sameIdentity("Mon Dec 28 10:58:59 2026", "Mon Dec 28 10:57:59 2026"), false);
  assert.equal(sameIdentity("Mon Dec 28 10:58:59 2026", "dead"), false);
});

test(
  "stale queued owner is pruned and never blocks later tickets",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    validationQueueState(f.path);
    f.sql((db) => {
      const id = db
        .prepare("INSERT INTO requests(owner, identity) VALUES (?, ?)")
        .run(2147483647, "dead").lastInsertRowid;
      db.prepare("INSERT INTO validation_waiting VALUES (?, ?)").run(id, 0);
    });
    const next = f.start("next");
    await f.started("next");
    f.release("next");
    await success(next);
    assert.equal(validationQueueState(f.path).queued, 0);
  },
);

test(
  "capacity updates persist, admit two, and reductions let existing work finish",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const a = f.start("a");
    await f.started("a");
    const b = f.start("b");
    await f.event(b, "queued");
    const c = f.start("c");
    await f.event(c, "queued");
    assert.equal(setValidationQueueCapacity(2, f.path).capacity, 2);
    await f.started("b");
    f.absent("c");
    assert.equal(setValidationQueueCapacity(1, f.path).running, 2);
    f.release("a");
    await success(a);
    f.absent("c");
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 1 });
    f.release("b");
    await success(b);
    await f.started("c");
    f.release("c");
    await success(c);
    for (const invalid of [0, -1, 1.5, NaN, Infinity])
      assert.throws(() => setValidationQueueCapacity(invalid, f.path), /positive integer/);
  },
);

test(
  "arguments, stdin, stdout, stderr and child exit status are preserved",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const args = ["37", "spaces and 'quotes'", "--flag=x", "$HOME", "", "a;b"];
    const client = f.start("echo", { mode: "echo", extra: args });
    client.process.stdin.end("stdin payload\n");
    await success(client, 37);
    assert.deepEqual(JSON.parse(client.stdout()), { args, stdin: "stdin payload\n", cwd: f.root });
    assert.match(client.stderr(), /fake-stderr/);
    const signaled = f.start("signal", { mode: "child-signal" });
    await success(signaled, 143);
    const missing = f.start("missing", { command: "/definitely/missing/cake-validator", args: [] });
    await success(missing, 1);
    assert.match(missing.stderr(), /launch failed/);
  },
);

test(
  "nested admission reuses the running lane rather than waiting behind itself",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const outer = f.start("outer", { mode: "nested", extra: [f.path] });
    await f.started("outer-nested");
    assert.deepEqual(validationQueueState(f.path), { capacity: 1, running: 1, queued: 0 });
    f.release("outer-nested");
    await success(outer);
  },
);

test(
  "nested pnpm scripts use one admission; CLI capacity persists across processes",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const cwd = repo(f.root, "repo");
    const path = validationQueuePath(cwd);
    f.registries.add(path);
    setValidationQueueCapacity(1, path);
    const exported = join(f.root, "exported-without-git");
    mkdirSync(exported);
    writeFileSync(
      join(exported, "package.json"),
      JSON.stringify({
        scripts: {
          archived: `node ${runnerPath} -- pnpm --dir ${cwd} inner`,
        },
      }),
    );
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        scripts: {
          outer: `node ${runnerPath} -- pnpm --dir ${exported} archived`,
          inner: `node ${runnerPath} -- node ${jobPath} ${f.root} inner`,
        },
      }),
    );
    const outer = f.start("unused", { command: "pnpm", args: ["outer"], cwd, queuePath: path });
    await f.started("inner");
    assert.deepEqual(validationQueueState(path), { capacity: 1, running: 1, queued: 0 });
    f.release("inner");
    await success(outer);
    for (const args of [["capacity", "2"], ["status"]]) {
      const result = spawnSync(process.execPath, [controlPath, ...args], { cwd, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        capacity: 2,
        running: 0,
        queued: 0,
        heavy: { capacity: 3, running: 0, queued: 0 },
        typecheck: { capacity: 2, running: 0, queued: 0 },
        tsc: { capacity: 1, running: 0, queued: 0 },
        light: { capacity: 2, running: 0, queued: 0 },
        focused: { capacity: 2, running: 0, queued: 0 },
        captureBuild: { capacity: 2, running: 0, queued: 0 },
        mergeCheck: { holdsPlace: false },
      });
    }
  },
);

test(
  "unrelated Git repositories are not serialized; forged inheritance cannot bypass admission",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t);
    const first = repo(f.root, "first");
    const second = repo(f.root, "second");
    const firstPath = validationQueuePath(first);
    const secondPath = validationQueuePath(second);
    f.registries.add(firstPath);
    f.registries.add(secondPath);
    assert.notEqual(firstPath, secondPath);
    setValidationQueueCapacity(1, firstPath);
    const a = f.start("a", { cwd: first, queuePath: undefined });
    await f.started("a");
    const b = f.start("b", { cwd: second, queuePath: undefined });
    await f.started("b");
    const forged = f.start("forged", {
      cwd: first,
      queuePath: undefined,
      env: {
        ...process.env,
        CAKE_VALIDATION_RUN: JSON.stringify({ owner: 2147483647, path: firstPath }),
      },
    });
    await f.event(forged, "queued");
    f.absent("forged");
    f.release("a");
    await success(a);
    await f.started("forged");
    f.release("forged");
    await success(forged);
    f.release("b");
    await success(b);
  },
);

test(
  "a test run gets fewer workers the more runs there are, also runs of a few named files",
  { timeout: 30_000 },
  async (t) => {
    const f = fixture(t, { capacity: null });
    const workers = (ci = false) => testWorkers(2, { ci, queuePath: f.path });
    const jobs = [];
    const counts = [];
    for (const [name, lane] of [["own"], ["named", "focused"], ["third"], ["fourth"]]) {
      jobs.push([name, f.start(name, { lane })]);
      await f.started(name);
      counts.push(workers());
    }
    assert.deepEqual(counts, [3, 2, 2, 1]);
    assert.equal(workers(true), 1);
    for (const [name, client] of jobs) {
      f.release(name);
      await success(client);
    }
    assert.equal(workers(), 3);
    assert.equal(testWorkers(2, { ci: false, queuePath: f.root }), 2);
  },
);

test("whole suites, builds and Electron runs are heavy; named files, lists and small tools are not", () => {
  const file = "tests/app/electron-run-queue.test.ts";
  for (const [name, ...args] of [
    ["test"],
    ["test", "tests/app"],
    ["test:integration"],
    ["build:slim"],
    ["test:electron:run", "tests/electron/example.spec.ts"],
    ["--", "vitest", "run"],
    ["--", "pnpm", "test"],
  ])
    assert.equal(isHeavy(name, args), true, [name, ...args].join(" "));
  for (const [name, ...args] of [
    ["test", file],
    ["test:electron:run", "--list"],
    ["test:validation"],
    ["typecheck"],
    ["lint"],
    ["visual:capture", "navigation"],
    ["--", "vitest", "run", file],
    ["--", "node", "--test"],
  ])
    assert.equal(isHeavy(name, args), false, [name, ...args].join(" "));
});

test("all heavy package entrypoints are gated; defaults bound workers and preserve native tsc", () => {
  for (const [name, entry] of Object.entries(validationCommands)) {
    assert.equal(manifest.scripts[name], `node scripts/validation-run.mjs ${name}`, name);
    assert.ok(entry.steps.length > 0);
  }
  const exempt = new Set([
    "start:server",
    "dev",
    "dev:agent",
    "dev:manual",
    "postinstall",
    "start",
    "start:direct",
    "electron:run",
    "electron:queue",
    "validation:queue",
    "validation:run",
    "build:start",
    "build:start:slim",
    "perf:accept",
    // Mostly waits for GitHub. Its tests on this Mac enter the queue by themselves.
    "check:github",
    // Waits until all lanes are empty, so it cannot be in one of them.
    "packages:update",
  ]);
  assert.deepEqual(
    Object.keys(manifest.scripts).filter((name) => !exempt.has(name) && !validationCommands[name]),
    [],
  );
  assert.match(manifest.scripts["build:start:slim"], /pnpm build:slim && pnpm start/);
  assert.deepEqual(validationCommands.typecheck.steps, [["node", "scripts/typecheck.ts"]]);
  assert.match(
    readFileSync("playwright.config.ts", "utf8"),
    /workers: Number\(process\.env\.CAKE_ELECTRON_WORKERS \|\| 1\),/,
  );
  assert.equal(validationPriority("test", []), 2);
  assert.equal(validationPriority("test", ["tests/app/example.test.ts"]), 0);
  assert.equal(validationPriority("test", ["navigation"]), 0);
  assert.equal(validationPriority("test", ["--reporter=default"]), 2);
  assert.equal(validationPriority("test", ["-t", "specific case"]), 0);
  assert.equal(validationPriority("test:integration", ["tests/integration/example.test.ts"]), 1);
  assert.equal(validationPriority("test:electron", ["tests/electron/example.spec.ts"]), 2);
  // Whole-suite Electron scripts outlast the default run deadline; targeted reruns do not.
  for (const name of ["test:electron", "test:electron:full"])
    assert.deepEqual(validationCommands[name].steps.at(-1), [
      "env",
      "CAKE_ELECTRON_RUN_TIMEOUT_MINUTES=180",
      "playwright",
      "test",
    ]);
  assert.deepEqual(validationCommands["test:electron:run"].steps, [["playwright", "test"]]);
  assert.match(readFileSync("playwright.config.ts", "utf8"), /CAKE_ELECTRON_RUN_TIMEOUT_MINUTES/);
});
