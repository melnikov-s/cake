import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkStepsOf } from "../../../../src/services/worktrees/check-steps";

const directory = mkdtempSync(join(tmpdir(), "cake-check-steps-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** As Cake runs a check. */
const sh = (script: string) => {
  const { status, stdout } = spawnSync("/bin/sh", ["-e", "-c", script], { encoding: "utf8" });
  return { status, stdout };
};

describe("the steps of a check command", () => {
  it.each([
    ["pnpm lint && pnpm test", ["pnpm lint", "pnpm test"]],
    ["pnpm lint &&\n  pnpm test \\\n  --run\n", ["pnpm lint", "pnpm test --run"]],
    ["pnpm lint\npnpm test;", ["pnpm lint", "pnpm test"]],
    ['echo "a && b" && (cd app && make) 2>&1', ['echo "a && b"', "(cd app && make) 2>&1"]],
    ["make | tee log; A=1 make test", ["make | tee log", "A=1 make test"]],
  ])("are those of %j", (script, commands) => {
    expect(checkStepsOf(script)?.commands).toEqual(commands);
  });

  it.each([
    "pnpm test",
    "",
    "a && b\nc",
    "a && b || c",
    "a & b",
    "if a; then b; fi",
    "for x in 1 2; do a; done",
    "a; echo $?",
    "set +e; a; b",
    "f() { a; }; f",
    "a <<END\nb && c\nEND",
    "a && # b\nc",
    'a "$(b; c)" && d',
    "a && 'b",
    "a &&",
  ])("stay unknown for %j", (script) => {
    expect(checkStepsOf(script)).toBeUndefined();
  });

  it.each([
    ["echo one && echo two && echo three", "1\n2\n"],
    ["echo one && false && echo three", "1\n"],
    ["exit 3 && echo two", undefined],
    ["echo one && (exit 7) && echo three", "1\n"],
    ["echo one\necho two\nexit 4\necho four", "1\n2\n"],
    ["echo one\nfalse\necho three", "1\n"],
    ["cd / && pwd && cd tmp", "1\n2\n"],
    ["VALUE=kept; echo $VALUE", "1\n"],
  ])("mark %j without changing its output or exit code", (script, marks) => {
    const file = join(mkdtempSync(join(directory, "it's ")), "marks");
    expect(sh(checkStepsOf(script)!.marked(file))).toEqual(sh(script));
    expect(existsSync(file) ? readFileSync(file, "utf8") : undefined).toBe(marks);
  });

  it("run also when the marks cannot be written", () => {
    const script = "echo one && echo two";
    expect(sh(checkStepsOf(script)!.marked(join(directory, "missing", "file")))).toEqual(
      sh(script),
    );
  });
});
