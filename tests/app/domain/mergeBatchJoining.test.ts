import { expect, it } from "vitest";
import type {
  MergeBatchRecord,
  MergeCheckRun,
} from "../../../src/contracts/worktrees/merge-queue-history";
import {
  JOIN_LIMIT,
  joiningPays,
  stepDurations,
  type JoinQuestion,
  type StepAhead,
} from "../../../src/domain/worktrees/mergeBatchJoining";

const step = (runs: StepAhead["runs"], duration?: number): StepAhead => ({ runs, duration });
const ask = (question: Partial<JoinQuestion>) =>
  joiningPays({ running: 1, waiting: 1, joined: 0, checks: [], ...question });

it.each<{ what: string; question: Partial<JoinQuestion>; joins: boolean }>([
  {
    what: "everything runs anyway, also without an estimate",
    question: { running: 9, checks: [{ steps: [step("all"), step("all", 5)] }] },
    joins: true,
  },
  { what: "nothing waits", question: { waiting: 0 }, joins: false },
  { what: "it joined as often as it may", question: { joined: JOIN_LIMIT }, joins: false },
  { what: "it may join once more", question: { joined: JOIN_LIMIT - 1 }, joins: true },
  {
    what: "a kept step has no estimate",
    question: { waiting: 9, checks: [{ steps: [step("kept"), step("all", 30)] }] },
    joins: false,
  },
  {
    // 2 × 25 minutes earlier, 1 × 5 minutes later
    what: "little was left out",
    question: { waiting: 2, checks: [{ steps: [step("kept", 5), step("all", 25)] }] },
    joins: true,
  },
  {
    // 2 × 5 minutes earlier, 1 × 25 minutes later
    what: "only a short remainder would run",
    question: { waiting: 2, checks: [{ steps: [step("all", 5), step("kept", 25)] }] },
    joins: false,
  },
  {
    what: "many wait for a short remainder",
    question: { waiting: 6, checks: [{ steps: [step("all", 5), step("kept", 25)] }] },
    joins: true,
  },
  {
    what: "both sides are equal",
    question: { waiting: 5, checks: [{ steps: [step("all", 5), step("kept", 25)] }] },
    joins: false,
  },
  {
    what: "a part has an unknown length",
    question: { waiting: 9, checks: [{ steps: [step("part", 30)] }] },
    joins: false,
  },
  {
    // Beside the long step, the kept one saves nothing.
    what: "a kept step would run beside a longer one",
    question: { running: 9, checks: [{ steps: [step("kept", 5), step("all", 30)], together: 0 }] },
    joins: true,
  },
  {
    // The first project runs 1 of 11 minutes, the second one all of its 30.
    what: "another project of the batch runs completely",
    question: {
      waiting: 1,
      checks: [{ steps: [step("all", 1), step("kept", 10)] }, { steps: [step("all", 30)] }],
    },
    joins: true,
  },
])("decides whether waiting work joins when $what: $joins", ({ question, joins }) => {
  expect(ask(question)).toBe(joins);
});

const run = (
  durations: Readonly<Record<string, number>>,
  value: Partial<MergeCheckRun> = {},
): MergeCheckRun => {
  let at = 0;
  const steps = Object.entries(durations).map(([command, duration]) => {
    const startedAt = at;
    at += duration;
    return { command, startedAt };
  });
  return {
    id: "run",
    projectPath: "/cake",
    command: "all",
    of: "batch",
    sessionIds: [],
    startedAt: 0,
    endedAt: at,
    result: "passed",
    steps,
    ...value,
  };
};
const batch = (...checks: MergeCheckRun[]): MergeBatchRecord => ({
  id: "batch",
  repository: "/cake/.git",
  projectPaths: ["/cake"],
  targetBranch: "main",
  startedBy: "timer",
  startedAt: 0,
  sessions: [],
  checks,
});

it("takes the middle of the last times that each step passed completely", () => {
  const batches = [
    // The failed step says nothing about how long all of it takes, the one before it does.
    batch(run({ lint: 4, test: 1 }, { result: "exit" }), run({ lint: 2, test: 30 })),
    batch(run({ test: 3 }, { retry: true }), run({ test: 99 }, { projectPath: "/docs" })),
    batch(run({ lint: 3, test: 10 }), run({ test: 20 })),
  ];
  expect(stepDurations(batches, "/cake", ["lint", "test", "build"])).toEqual([3, 20, undefined]);
});
