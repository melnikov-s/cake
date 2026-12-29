import { expect, it } from "vitest";
import { checkFailureIn } from "../../../../src/services/worktrees/check-failure";

it.each([
  [
    "Vitest",
    "\u001b[31m FAIL \u001b[39m a.test.ts > adds\n\nAssertionError: expected 1 to be 2\n FAIL  a.test.ts > adds",
    ["a.test.ts > adds"],
    "AssertionError: expected 1 to be 2",
  ],
  [
    "Vitest, for tests that share an error",
    " FAIL  a.test.ts > adds\n FAIL  a.test.ts > takes\nError: no server\n⎯⎯⎯⎯[1/2]⎯",
    ["a.test.ts > adds", "a.test.ts > takes"],
    "Error: no server",
  ],
  [
    "pytest",
    "FAILED tests/test_a.py::test_adds - assert 1 == 2",
    ["tests/test_a.py::test_adds"],
    "assert 1 == 2",
  ],
  [
    "Go",
    "    --- FAIL: TestAdds/zero (0.00s)\n        a_test.go:5: got 1",
    ["TestAdds/zero"],
    "a_test.go:5: got 1",
  ],
  [
    "TAP",
    "not ok 3 - adds\n  ---\n  duration_ms: 1.2\n  error: 'expected 1'\nnot ok 4 - later # TODO",
    ["adds"],
    "error: 'expected 1'",
  ],
])("finds the failed tests and the first error of %s", (_runner, output, names, error) => {
  expect(checkFailureIn(output, false)).toMatchObject({ failedTests: { names }, error });
});

it.each([
  [
    "a type check",
    "src/a.ts(9,1): warning TS377021: unknown\nsrc/a.ts(3,5): error TS2322: Type 'x' is wrong.\n  More about it",
    "src/a.ts(3,5): error TS2322: Type 'x' is wrong.",
  ],
  [
    "a lint rule in a frame",
    "  ! eslint(no-unused-vars): 'b' is unused.\n     ,-[src/b.ts:1:1]\n\n  x eslint(no-debugger): `debugger` is not allowed\n     ,-[src/a.ts:3:5]",
    "src/a.ts:3:5: eslint(no-debugger): `debugger` is not allowed",
  ],
  [
    "a lint rule on one line",
    "/a.ts:2:7: warning eslint(no-unused-vars): unused\n/a.ts:1:1: error eslint(no-debugger): not allowed",
    "/a.ts:1:1: error eslint(no-debugger): not allowed",
  ],
  [
    "an unused export",
    "Unused exports (1)\nSkeletonRows  function  src/a.tsx:95:17",
    "Unused exports (1): SkeletonRows function src/a.tsx:95:17",
  ],
  [
    "a program that ended with an error",
    "node:events:486\n      throw er;\n\nError: Worker exited with SIGTERM\n    at emit (node:events:520:35)\n\nNode.js v24.9.0",
    "Error: Worker exited with SIGTERM",
  ],
  [
    "a format check",
    "Checking formatting...\n\nsrc/a.ts (2ms)\n\nFormat issues found in above 1 files.",
    "src/a.ts is not formatted",
  ],
])("finds the first error of %s", (_check, output, error) => {
  const failure = checkFailureIn(output, false);
  expect(failure.error).toBe(error);
  expect(failure.failedTests).toBeUndefined();
});

it("names no error that it does not know, and gives the command's own last line", () => {
  const failure = checkFailureIn(
    "Found 9 warnings and 0 errors.\nthe disk is full\n ELIFECYCLE  Command failed.\n[cake:validation] released #1\n# check exited with 1\n",
    false,
  );
  expect(failure).toEqual({ lastLine: "the disk is full" });
});

it("says when there can be more failed tests, and nothing when no test is named", () => {
  const many = Array.from({ length: 25 }, (_, index) => `FAIL a.test.ts > case ${index}`).join(
    "\n",
  );
  const { failedTests } = checkFailureIn(many, false);
  expect(failedTests).toMatchObject({ partial: true });
  expect(failedTests?.names).toHaveLength(20);
  expect(checkFailureIn("FAIL a.test.ts > adds", true).failedTests?.partial).toBe(true);
  expect(
    checkFailureIn("FAIL 3 of 20 suites\nerror: command failed", false).failedTests,
  ).toBeUndefined();
});
