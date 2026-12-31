import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** The steps that a check marked, without their times. */
const marksIn = (file: string) => {
  const marks = readFileSync(file, "utf8");
  expect(marks).toMatch(/^(\d+ \d{10}\n)*$/);
  return marks.replace(/ \d+/g, "");
};

const marked = (script: string, file: string, logs: ReadonlyArray<string> = []) => {
  const steps = checkStepsOf(script)!;
  return steps.only(steps.commands.map((_, step) => ({ step }))).marked(file, logs, []);
};

describe("the steps of a check command", () => {
  it.each([
    ["pnpm lint && pnpm test", ["pnpm lint", "pnpm test"]],
    ["pnpm lint &&\n  pnpm test \\\n  --run\n", ["pnpm lint", "pnpm test --run"]],
    ["pnpm lint\npnpm test;", ["pnpm lint", "pnpm test"]],
    ['echo "a && b" && (cd app && make) 2>&1', ['echo "a && b"', "(cd app && make) 2>&1"]],
    ["make | tee log; A=1 make test", ["make | tee log", "A=1 make test"]],
    [
      "{ [ ! -L deps ] || rm deps; } && pnpm lint && { a && b; } 2>&1",
      ["{ [ ! -L deps ] || rm deps; }", "pnpm lint", "{ a && b; } 2>&1"],
    ],
    ["{\n  a\n  b\n}\npnpm test", ["{ a b }", "pnpm test"]],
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
    "{ a; b; }",
    "{ a; { b; }; } && c",
    "{ a & } && b",
    "{ a & b; } && c",
    "{ a; && b",
    "{ case x in y) a;; esac; } && b",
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
    ["{ false || VALUE=kept; } && echo $VALUE && false", "1\n2\n"],
    ["{ echo one; false; } && echo two", undefined],
    ["{ false; echo one; }\necho two", undefined],
  ])("mark %j without changing its output or exit code", (script, marks) => {
    const file = join(mkdtempSync(join(directory, "it's ")), "marks");
    expect(sh(marked(script, file))).toEqual(sh(script));
    expect(existsSync(file) ? marksIn(file) : undefined).toBe(marks);
  });

  it.each(["echo one && { echo two; } && echo three ;", "echo one\n{ echo two; }\necho three\n"])(
    "of %j can run without the others",
    (script) => {
      const steps = checkStepsOf(script)!;
      const file = join(mkdtempSync(join(directory, "part-")), "marks");
      const some = steps.only([{ step: 2 }, { step: 1 }]);
      expect(some).toMatchObject({ commands: ["{ echo two; }", "echo three"], steps: [1, 2] });
      expect(sh(some.script)).toEqual({ status: 0, stdout: "two\nthree\n" });
      expect(sh(some.marked(file, [], []))).toEqual(sh(some.script));
      expect(marksIn(file)).toBe("1\n");
      expect(steps.only([{ step: 0 }, { step: 1 }, { step: 2 }]).script).toBe(script);
    },
  );

  it.each([
    ["cd / && false && pwd", "/\n"],
    ["export A=1 && false && echo $A", "1\n"],
    ['A="1 2" && false && echo $A', "1 2\n"],
    ["{ [ -e /none ] || A=3; }\nfalse\necho $A", "3\n"],
    ["A=1 false && B=2 false && echo done", "done\n"],
  ])("of %j keep what sets up the shell for the last one", (script, stdout) => {
    expect(sh(checkStepsOf(script)!.only([{ step: 2 }]).script)).toEqual({ status: 0, stdout });
  });

  it.each([
    ["echo narrow || true", { status: 0, stdout: "narrow\nthree\n" }],
    ["false\necho never", { status: 1, stdout: "" }],
    ["echo it's (not) closed", { status: 2, stdout: "" }],
    ["exit 0", { status: 0, stdout: "three\n" }],
  ])("can be replaced by %j, which fails as a whole", (command, result) => {
    const steps = checkStepsOf("echo one && echo two && echo three")!;
    const { script, commands } = steps.only([{ step: 1, command }, { step: 2 }]);
    expect(commands).toEqual([command, "echo three"]);
    expect(sh(script)).toEqual(result);
  });

  it.each([
    ["a && b\n# parallel\nc\nd", ["a", "b", "c", "d"], 2],
    [
      "a\n\n  #  parallel \n\nb --x \\\n  --y\n# why c is here\nc # slow\n",
      ["a", "b --x --y", "c # slow"],
      1,
    ],
    ["# parallel\na && b\nc; d\n(cd e && f) || g", ["a && b", "c; d", "(cd e && f) || g"], 0],
    ["a\n# parallel\n{ b; c; }", ["a", "{ b; c; }"], 1],
  ])("can run together after the mark in %j", (script, commands, together) => {
    expect(checkStepsOf(script)).toMatchObject({ commands, together });
  });

  it.each(["a && b && c", "a\nb\nc", "{ a; b; } && c"])("never run together in %j", (script) => {
    expect(checkStepsOf(script)).not.toHaveProperty("together");
  });

  it.each([
    "a\n# parallel",
    "a\n# parallel\nb\n# parallel\nc",
    "a || b\n# parallel\nc",
    "a\n# parallel\nb &\nc",
    "a\n# parallel\nb &&\nc",
    "a\n# parallel\necho 'b\nc'",
    "a\n# parallel\n(b\nc)",
    "a\n# parallel\nif b; then c; fi",
    "a\n# parallel\n{ b\nc; }",
    "a\n# parallel\nb <<END\nEND",
    "a\n# in parallel\nb",
    "cat <<END\n# parallel\nEND",
    "echo 'a\n# parallel\nb'",
  ])("stay unknown for %j", (script) => {
    expect(checkStepsOf(script)).toBeUndefined();
  });

  it.each([
    ["cd / && false\n# parallel\nfalse\npwd", { status: 0, stdout: "/\n" }],
    ["A=1\nfalse\n# parallel\nfalse\necho $A; false; echo 2", { status: 1, stdout: "1\n" }],
    ["cd / && false\n# parallel\nfalse\nfalse || pwd # here", { status: 0, stdout: "/\n" }],
    ['cd / && false\n# parallel\nexport A=1\necho "<$A>"', { status: 0, stdout: "<>\n" }],
    ["cd / && false\n# parallel\nfalse\npwd; false; pwd", { status: 1, stdout: "/\n" }],
  ])("of %j run alone with what sets up the shell before the mark", (script, result) => {
    const steps = checkStepsOf(script)!;
    expect(sh(steps.only([{ step: 3 }]).script)).toEqual(result);
  });

  it("can be replaced when they run beside others", () => {
    const steps = checkStepsOf("cd /\n# parallel\nfalse\nfalse")!;
    const { script, commands } = steps.only([{ step: 2, command: "pwd || true" }]);
    expect(commands).toEqual(["pwd || true"]);
    expect(sh(script)).toEqual({ status: 0, stdout: "/\n" });
  });

  it.each([
    "cd / && { pwd; echo oops >&2; } && false && pwd",
    "cd /\npwd; echo oops >&2\nfalse\npwd",
  ])("of %j each write to a log of their own", (script) => {
    const folder = mkdtempSync(join(directory, "it's "));
    const logs = checkStepsOf(script)!.commands.map((_, step) => join(folder, `${step}.log`));
    for (const log of logs) writeFileSync(log, "");
    const run = marked(script, join(folder, "marks"), logs);
    expect(sh(`exec >>"${logs[0]}" 2>&1\n${run}`).status).toBe(1);
    const all = logs.map((log) => readFileSync(log, "utf8"));
    expect(all.join("")).toBe("/\noops\n");
    expect(all[0]).toBe("");
    expect(all.at(-1)).toBe("");
  });

  it("run also when the marks cannot be written", () => {
    const script = "echo one && echo two";
    expect(sh(marked(script, join(directory, "missing", "file")))).toEqual(sh(script));
  });
});
