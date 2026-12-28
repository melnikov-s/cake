import { expect, it } from "vitest";
import { failedTestsIn } from "../../../../src/services/worktrees/failed-tests";

it.each([
  [
    "Vitest",
    "\u001b[31m FAIL \u001b[39m a.test.ts > adds\n FAIL  a.test.ts > adds",
    ["a.test.ts > adds"],
  ],
  ["pytest", "FAILED tests/test_a.py::test_adds - assert 1 == 2", ["tests/test_a.py::test_adds"]],
  ["Go", "    --- FAIL: TestAdds/zero (0.00s)", ["TestAdds/zero"]],
  ["TAP", "not ok 3 - adds\nnot ok 4 - later # TODO", ["adds"]],
])("finds the failed tests that %s names", (_runner, output, names) => {
  expect(failedTestsIn(output, false)).toEqual({ names });
});

it("says when there can be more, and nothing when no test is named", () => {
  const many = Array.from({ length: 25 }, (_, index) => `FAIL a.test.ts > case ${index}`).join(
    "\n",
  );
  expect(failedTestsIn(many, false)).toMatchObject({ partial: true });
  expect(failedTestsIn(many, false)?.names).toHaveLength(20);
  expect(failedTestsIn("FAIL a.test.ts > adds", true)?.partial).toBe(true);
  expect(failedTestsIn("FAIL 3 of 20 suites\nerror: command failed", false)).toBeUndefined();
});
