import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { electronQueueState } from "../../scripts/electron-run-queue.mjs";
import {
  sideQueuePath,
  sideQueueState,
  validationQueuePath,
  validationQueueState,
} from "../../scripts/validation-queue.mjs";
import { writeWholeFile } from "../helpers/write-whole-file.ts";

const clientPath = resolve("tests/fixtures/validation-queue-client.mjs");
const jobPath = resolve("tests/fixtures/validation-queue-job.mjs");
const script = resolve("scripts/update-packages.mjs");
const lanes = ["typecheck", "tsc", "light", "focused", "captureBuild"];

async function eventually(probe, message) {
  const deadline = Date.now() + 15_000;
  // test-time: watchdog — Bound observation of the validation queue in another process.
  while (Date.now() < deadline) {
    if (probe()) return;
    // test-time: process — Recheck externally written markers without spinning.
    await delay(25);
  }
  assert.fail(typeof message === "function" ? message() : message);
}

/** A main checkout with a pnpm that only copies the lockfile, as the real one does at its end. */
function fixture(t) {
  const root = realpathSync(mkdtempSync("/tmp/cake-packages-test-"));
  const checkout = join(root, "main");
  const bin = join(root, "bin");
  const calls = join(root, "pnpm-calls");
  const captures = join(root, "captures.sqlite");
  const git = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" });
  mkdirSync(join(checkout, "node_modules/.pnpm"), { recursive: true });
  mkdirSync(bin);
  const lock = join(checkout, "pnpm-lock.yaml");
  const installed = join(checkout, "node_modules/.pnpm/lock.yaml");
  writeFileSync(lock, "one\n");
  writeFileSync(installed, "one\n");
  writeFileSync(join(checkout, "package.json"), "{}\n");
  writeFileSync(join(checkout, ".gitignore"), "node_modules\n");
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("add", ".");
  git("commit", "-qm", "Base");
  const pnpm = (body) =>
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh\necho "$* CI=\${CI-unset}" >> '${calls}'\n${body}\n`,
      { mode: 0o755 },
    );
  pnpm("cp pnpm-lock.yaml node_modules/.pnpm/lock.yaml");
  const queue = validationQueuePath(checkout);
  const children = [];
  const start = (args, env = {}) => {
    const { CAKE_VALIDATION_RUN: _, CAKE_MERGE_CHECK: __, ...inherited } = process.env;
    const child = spawn(process.execPath, args, {
      cwd: checkout,
      env: { ...inherited, CI: "1", PATH: `${bin}:${process.env.PATH}`, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => (output += chunk));
    const exit = new Promise((done) => child.once("exit", done));
    children.push({ child, exit });
    return { child, exit, output: () => output };
  };
  t.after(async () => {
    for (const { child } of children) child.kill();
    await Promise.all(children.map(({ exit }) => exit));
    for (const path of [queue, ...lanes.map((lane) => sideQueuePath(lane, queue))])
      await rm(path, { force: true });
    await rm(root, { recursive: true, force: true });
  });
  return {
    checkout,
    git,
    pnpm,
    installed: () => readFileSync(installed, "utf8"),
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []),
    /** Work that merged into main and needs other packages. */
    merge: (packages) => {
      writeFileSync(lock, packages);
      git("commit", "-qam", "Change packages");
    },
    /** As Cake runs it after a merge. */
    update: () => start([script], { CAKE_TEST_CAPTURE_QUEUE: captures }),
    /** A check in another worktree of the same repository. */
    check: (name, lane) => {
      const job = start([
        clientPath,
        JSON.stringify({ args: [jobPath, root, name], cwd: root, queuePath: queue, lane }),
      ]);
      return {
        ...job,
        started: () => existsSync(join(root, `${name}.started`)),
        release: () => writeWholeFile(join(root, `${name}.release`), "0"),
      };
    },
    /** Nothing of this keeps a later check waiting. */
    assertFree: () => {
      for (const state of [
        validationQueueState(queue),
        ...lanes.map((lane) => sideQueueState(lane, queue)),
        electronQueueState(captures),
      ])
        assert.deepEqual([state.running, state.queued], [0, 0]);
    },
  };
}

test("installs once after a merge that changed the packages, and not after one that did not", async (t) => {
  const project = fixture(t);
  const before = project.update();
  assert.equal(await before.exit, 0, before.output());
  assert.deepEqual(project.calls(), []);

  project.merge("two\n");
  const changed = project.update();
  assert.equal(await changed.exit, 0, changed.output());
  // Without CI, pnpm stops instead of deleting the whole folder.
  assert.deepEqual(project.calls(), ["install --frozen-lockfile CI=unset"]);
  assert.equal(project.installed(), "two\n");
  assert.equal(project.git("status", "--porcelain"), "");

  writeFileSync(join(project.checkout, "other.txt"), "other\n");
  project.git("add", ".");
  project.git("commit", "-qm", "No packages");
  assert.equal(await project.update().exit, 0);
  assert.equal(project.calls().length, 1);
  project.assertFree();
});

for (const lane of [undefined, "typecheck", "tsc"])
  test(`waits for a running check (${lane ?? "main"} lane) and keeps later ones waiting until the install is over`, async (t) => {
    const project = fixture(t);
    const running = project.check("running", lane);
    await eventually(running.started, running.output);
    project.merge("two\n");
    project.pnpm(
      `while [ ! -e ../go ]; do sleep 0.05; done\ncp pnpm-lock.yaml node_modules/.pnpm/lock.yaml`,
    );
    const update = project.update();
    await eventually(() => update.output().includes("Waiting for 1 running"), update.output);
    const later = project.check("later", lane);
    await eventually(() => later.output().includes("packages are updated first"), later.output);
    assert.deepEqual(project.calls(), []);

    running.release();
    await eventually(() => project.calls().length === 1, update.output);
    assert.equal(await running.exit, 0);
    assert.equal(later.started(), false);
    writeFileSync(join(project.checkout, "../go"), "");
    assert.equal(await update.exit, 0, update.output());
    await eventually(later.started, later.output);
    later.release();
    assert.equal(await later.exit, 0);
  });

test("reports a failing install with its output, and lets checks go on", async (t) => {
  const project = fixture(t);
  project.merge("two\n");
  project.pnpm("echo ERR_PNPM_TEST; exit 3");
  const update = project.update();
  assert.equal(await update.exit, 1);
  assert.match(update.output(), /ERR_PNPM_TEST/);
  assert.match(update.output(), /pnpm install failed with exit code 3/);
  assert.equal(project.calls().length, 1);
  project.assertFree();
});

test("installs nothing from uncommitted changes or through the link of a worktree", async (t) => {
  const project = fixture(t);
  appendFileSync(join(project.checkout, "pnpm-lock.yaml"), "local\n");
  const local = project.update();
  assert.equal(await local.exit, 1);
  assert.match(local.output(), /uncommitted changes:\n ?M pnpm-lock\.yaml/);
  await rm(join(project.checkout, "node_modules"), { recursive: true });
  symlinkSync("/tmp", join(project.checkout, "node_modules"));
  const linked = project.update();
  assert.equal(await linked.exit, 1);
  assert.match(linked.output(), /uses the packages of another checkout/);
  assert.deepEqual(project.calls(), []);
  project.assertFree();
});
