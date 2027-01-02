import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { validationQueuePath } from "../../scripts/validation-queue.mjs";

const script = resolve("scripts/check.mjs");

/** A branch in a repository of its own. Its tools only record what they get, without options. */
function branch(t) {
  const root = mkdtempSync(join(tmpdir(), "cake-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const cwd = join(root, "repo");
  const log = join(root, "log");
  const write = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const git = (...args) => {
    const result = spawnSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  mkdirSync(bin);
  for (const tool of ["oxfmt", "oxlint"])
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\nfor arg; do case "$arg" in -*) ;; *) echo "${tool} $arg" >> "${log}";; esac; done\n[ "$FAILS" != ${tool} ]\n`,
      { mode: 0o755 },
    );
  // One line for each command: `pnpm --silent typecheck` fails with FAILS=typecheck.
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\nshift\necho "pnpm $*" >> "${log}"\n[ "$FAILS" != "$1" ]\n`,
    { mode: 0o755 },
  );
  write("src/old.ts", "");
  write("src/removed.ts", "");
  write("tests/app/old.test.ts", "");
  write("tests/app/removed.test.ts", "");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "Start");
  git("switch", "-qc", "task");
  const queue = validationQueuePath(cwd).replace(/\.sqlite$/, "");
  t.after(() => {
    for (const file of globSync(`${queue}.*`)) rmSync(file, { force: true });
  });
  return {
    write,
    remove: (path) => rmSync(join(cwd, path)),
    git,
    check(args = [], env = {}) {
      writeFileSync(log, "");
      const result = spawnSync(process.execPath, [script, ...args], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, ...env },
      });
      return { ...result, ran: readFileSync(log, "utf8").split("\n").filter(Boolean) };
    },
  };
}

test("fails on a live clock assertion in a changed test, committed or not yet added", (t) => {
  const { write, git, check } = branch(t);
  write("tests/app/new.test.ts", "expect(Date.now() - started).toBeLessThan(500);\n");
  for (const commit of [false, true]) {
    if (commit) {
      git("add", ".");
      git("commit", "-qm", "Add a test");
    }
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /tests\/app\/new\.test\.ts:1: Don't assert on live elapsed time/);
    assert.match(result.stdout, /Failed: format and lint/);
  }
});

test("formats every changed file and gives Oxlint only those that the merge check lints", (t) => {
  const { write, git, check } = branch(t);
  write("src/new file.ts", "");
  write("tests/fixtures/rich-integration.ts", "");
  git("add", ".");
  git("commit", "-qm", "Add files");
  write("src/old.ts", "export {};\n");
  write("scripts/new.mjs", "");
  git("rm", "-q", "src/removed.ts");
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.ran.filter((line) => line.startsWith("ox")).sort(), [
    "oxfmt scripts/new.mjs",
    "oxfmt src/new file.ts",
    "oxfmt src/old.ts",
    "oxfmt tests/fixtures/rich-integration.ts",
    "oxlint src/new file.ts",
    "oxlint src/old.ts",
    "oxlint tests/fixtures/rich-integration.ts",
  ]);
});

test("starts no tool without changes, because they would take the whole repository", (t) => {
  const result = branch(t).check();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.ran, []);
  assert.match(result.stdout, /Passed/);
});

test("checks the types if a TypeScript file changed or was removed, and not otherwise", (t) => {
  const { write, remove, git, check } = branch(t);
  const typechecks = () => check().ran.includes("pnpm typecheck");
  write("AGENTS.md", "");
  write("scripts/new.mjs", "");
  assert.equal(typechecks(), false);
  assert.match(check().stdout, /skipped types: no TypeScript changed/);
  write("pnpm-lock.yaml", "");
  assert.equal(typechecks(), true);
  remove("pnpm-lock.yaml");
  assert.equal(typechecks(), false);
  git("rm", "-q", "src/removed.ts");
  assert.equal(typechecks(), true);
});

test("runs each changed or named test with the command that includes it, and no Electron spec", (t) => {
  const { write, git, check } = branch(t);
  write("tests/app/changed.test.tsx", "");
  write("tests/integration/changed.test.ts", "");
  git("add", ".");
  git("commit", "-qm", "Add tests");
  write("tests/full-app/changed.test.ts", "");
  write("tests/tooling/changed.test.mjs", "");
  write("tests/electron/changed.smoke.spec.ts", "");
  write("tests/fixtures/changed.test.ts", "");
  git("rm", "-q", "tests/app/removed.test.ts");
  // One that did not change, and one that did and is named as well.
  const result = check(["tests/app/old.test.ts", "./tests/app/changed.test.tsx"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.ran.filter((line) => line.startsWith("pnpm")).sort(), [
    "pnpm test tests/app/changed.test.tsx tests/full-app/changed.test.ts tests/app/old.test.ts",
    "pnpm test:integration tests/integration/changed.test.ts",
    "pnpm typecheck",
    "pnpm validation:run -- node --test --test-concurrency=1 tests/tooling/changed.test.mjs",
  ]);
  assert.match(result.stdout, /\[cake:check\] Passed/);
  assert.match(result.stdout, /passed {2}pnpm test \(3 files\)/);
  assert.match(result.stdout, /not run tests\/electron\/changed\.smoke\.spec\.ts: Electron specs/);
  assert.match(result.stdout, /not run tests\/fixtures\/changed\.test\.ts: no test command/);
});

test("says that code changed without a test, and does not call that a pass", (t) => {
  const { write, check } = branch(t);
  write("AGENTS.md", "");
  assert.match(check().stdout, /\[cake:check\] Passed/);
  write("src/old.ts", "export {};\n");
  // An Electron spec does not count, because it is not run.
  write("tests/electron/changed.smoke.spec.ts", "");
  const untested = check();
  assert.equal(untested.status, 0, untested.stderr);
  assert.match(untested.stdout, /\[cake:check\] Not tested/);
  assert.match(untested.stdout, /Code changed, but no test ran/);
  const tested = check(["tests/app/old.test.ts"]);
  assert.match(tested.stdout, /\[cake:check\] Passed/);
  assert.doesNotMatch(tested.stdout, /no test ran/);
});

test("runs the later steps after one fails, and names what failed", (t) => {
  const { write, check } = branch(t);
  write("src/old.ts", "export {};\n");
  write("tests/app/old.test.ts", "export {};\n");
  write("tests/integration/new.test.ts", "");
  const all = check().ran;
  for (const [tool, name] of [
    ["oxfmt", "format and lint"],
    ["oxlint", "format and lint"],
    ["typecheck", "types"],
    ["test", "pnpm test "],
    ["test:integration", "pnpm test:integration "],
  ]) {
    const result = check([], { FAILS: tool });
    assert.equal(result.status, 1, tool);
    assert.deepEqual(result.ran, all, tool);
    assert.ok(result.stdout.includes(`[cake:check] Failed: ${name}`), result.stdout);
  }
});

test("a path that is not an existing test file stops the check before it starts", (t) => {
  const { write, check } = branch(t);
  write("src/old.ts", "export {};\n");
  for (const path of ["tests/app/missing.test.ts", "tests/app", "src/old.ts", "--watch"]) {
    const result = check([path]);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`${path} is not an existing test file`), result.stderr);
    assert.deepEqual(result.ran, []);
  }
});
