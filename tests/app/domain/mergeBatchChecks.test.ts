import { expect, it } from "vitest";
import type { FailedTests } from "../../../src/contracts/worktrees/merge-queue-history";
import {
  isAnotherFailure,
  isSameFailure,
  type FailedCheck,
  type FailedChecks,
} from "../../../src/domain/worktrees/mergeBatchChecks";

const failed = (step: number | undefined, failedTests?: FailedTests): FailedCheck => ({
  passed: false,
  reason: "exit",
  message: "It failed.",
  logPath: "/logs/check.log",
  run: undefined,
  step,
  ...(failedTests ? { failedTests } : null),
});
const tests = (...names: string[]): FailedTests => ({ names });

it.each([
  { what: "another step", before: failed(0), now: failed(1), same: false },
  { what: "the same step without names", before: failed(0), now: failed(0), same: true },
  { what: "no known step", before: failed(undefined), now: failed(undefined), same: true },
  {
    what: "a shared test",
    before: failed(1, tests("a", "b")),
    now: failed(1, tests("b", "c")),
    same: true,
  },
  {
    what: "only other tests",
    before: failed(1, tests("a")),
    now: failed(1, tests("b")),
    same: false,
  },
  {
    what: "other tests of an incomplete list",
    before: failed(1, { names: ["a"], partial: true }),
    now: failed(1, tests("b")),
    same: true,
  },
])("tells whether a failure came back: $what", ({ before, now, same }) => {
  expect(isSameFailure(before, now)).toBe(same);
});

it.each<{ what: string; before: FailedChecks; now: FailedChecks; another: boolean }>([
  {
    what: "one of two failures is left",
    before: [failed(1), failed(3, tests("a"))],
    now: [failed(3, tests("a"))],
    another: false,
  },
  {
    what: "a new failure comes beside an old one",
    before: [failed(1)],
    now: [failed(1), failed(2)],
    another: false,
  },
  {
    what: "only other steps fail",
    before: [failed(1), failed(2)],
    now: [failed(3, tests("a"))],
    another: true,
  },
  {
    what: "a step that had no result before fails",
    before: [failed(1), { ...failed(3), reason: "timeout" }],
    now: [failed(3)],
    another: true,
  },
])("tells whether steps that ran at the same time failed anew: $what", (item) => {
  expect(isAnotherFailure(item.before, item.now)).toBe(item.another);
});
