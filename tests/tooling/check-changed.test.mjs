import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";

const script = resolve("scripts/check-changed.mjs");

/** A branch in a repository of its own, with formatters and linters that only record their paths. */
function branch(t) {
  const root = mkdtempSync(join(tmpdir(), "cake-check-changed-"));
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
  write("src/old.ts", "");
  write("src/removed.ts", "");
  write("tests/app/old.test.ts", "");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "Start");
  git("switch", "-qc", "task");
  return {
    write,
    git,
    check(env = {}) {
      writeFileSync(log, "");
      const result = spawnSync(process.execPath, [script], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, ...env },
      });
      return { ...result, ran: readFileSync(log, "utf8").split("\n").filter(Boolean).sort() };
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
    assert.deepEqual(result.ran, ["oxfmt tests/app/new.test.ts"]);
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
  assert.deepEqual(result.ran, [
    "oxfmt scripts/new.mjs",
    "oxfmt src/new file.ts",
    "oxfmt src/old.ts",
    "oxfmt tests/fixtures/rich-integration.ts",
    "oxlint src/new file.ts",
    "oxlint src/old.ts",
    "oxlint tests/fixtures/rich-integration.ts",
  ]);
  for (const tool of ["oxfmt", "oxlint"]) assert.equal(check({ FAILS: tool }).status, 1, tool);
});

test("starts neither tool without changes, because they would take the whole repository", (t) => {
  const result = branch(t).check();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.ran, []);
});
