import { describe, expect, it } from "vitest";
import type { MergeCheckRun } from "../../../src/contracts/worktrees/merge-queue-history";
import {
  mergeStopText,
  sessionTitles,
  type MergeQueueRestart,
} from "../../../src/contracts/worktrees/merge-stop-text";
import {
  agentProblem,
  checkProblem,
  stoppedProblem,
} from "../../../src/domain/worktrees/mergeQueueProblems";

const minutes = (count: number) => count * 60_000;
const commands = ["pnpm format:check", "pnpm lint", "pnpm typecheck", "pnpm test"];
/** A check whose steps started at these minutes. */
const run = (
  result: NonNullable<MergeCheckRun["result"]>,
  started: ReadonlyArray<number>,
  ended: number,
  more: Partial<MergeCheckRun> = {},
): MergeCheckRun => ({
  id: "run",
  projectPath: "/project",
  command: commands.join(" && "),
  of: "batch",
  sessionIds: [],
  startedAt: 0,
  endedAt: minutes(ended),
  result,
  steps: commands.map((command, index) => ({
    command,
    ...(started[index] === undefined ? null : { startedAt: minutes(started[index]) }),
  })),
  ...more,
});
const failure = (
  check: MergeCheckRun,
  more: Partial<Parameters<typeof checkProblem>[0][0]> = {},
) => ({
  passed: false as const,
  reason: check.result as "exit",
  message: "The worktree check command failed.\nLast output:\nraw",
  logPath: "/logs/check.log",
  run: check,
  ...more,
});
const limits = { runs: 3, timeLimit: minutes(60) };

describe("why a check stopped the queue", () => {
  it("says how long the Mac slept, and does not repeat what failed meanwhile", () => {
    const problem = checkProblem(
      [failure(run("sleep", [0, 1, 1.5, 3], 65), { reason: "sleep", slept: minutes(60) })],
      limits,
    );
    expect(problem.detail.split("\n\n")).toEqual([
      "The Mac slept while the check was running. Tests and connections can time out during sleep, so this failure does not show whether the work is good.",
      "The last check took 65 minutes, and the Mac was asleep for about 60 minutes of that. It ended in the tests (pnpm test). Cake ran the check 3 times, and the Mac slept each time.",
    ]);
    expect(problem).toMatchObject({ needsUser: true, output: expect.stringContaining("raw") });
    expect(problem.cause).toBeUndefined();
  });

  it("does not guess why a check ran out of time, but says what is known", () => {
    const check = run("timeout", [0, 1, 1.5, 26], 60, {
      estimate: { duration: minutes(12), runs: 4 },
    });
    const { detail } = checkProblem([failure(check, { reason: "timeout" })], limits);
    expect(detail.split("\n\n")).toEqual([
      "The check was not finished after 60 minutes, which is its time limit, so Cake stopped it. Cake does not know why it took so long.",
      "The tests (pnpm test) were still running, for 34 minutes by then. The whole check usually takes about 12 minutes.",
    ]);
  });

  it("says that the check could not start", () => {
    const problem = checkProblem(
      [
        failure(run("start", [], 0), {
          reason: "start",
          message: "The worktree check command could not run to completion: no such directory",
        }),
      ],
      limits,
    );
    expect(problem.summary).toBe("Check could not start");
    expect(problem.detail).toBe(
      "Cake could not run the check command, so nothing was checked.\n\nIt could not run to completion: no such directory",
    );
  });

  it.each([
    [[0], "The format check (pnpm format:check)"],
    [[0, 1], "The lint check (pnpm lint)"],
    [[0, 1, 2], "The type check (pnpm typecheck)"],
    [[0, 1, 2, 3], "The tests (pnpm test)"],
  ])("names the step that failed", (started, step) => {
    const { detail } = checkProblem(
      [failure(run("exit", started, 4), { error: "src/a.ts(3,5): error TS2322: Wrong." })],
      limits,
    );
    expect(detail).toContain(
      `${step} failed, 4 minutes after the check started.\nsrc/a.ts(3,5): error TS2322: Wrong.`,
    );
  });

  it("only quotes a command that could be more than one kind of check", () => {
    const { steps: _, ...check } = run("exit", [], 4, {
      command: "pnpm lint && pnpm test || true",
    });
    expect(checkProblem([failure(check)], limits).detail).toContain(
      "The command “pnpm lint && pnpm test || true” failed",
    );
  });

  const failedTest = failure(run("exit", [0, 1, 2, 3], 5), {
    failedTests: { names: ["sidebar.test.ts > counts rows", "sidebar.test.ts > keeps the count"] },
    error: "AssertionError: expected 2 to be 3",
  });

  it("names the failed test with its error when the agent of the batch gives up", () => {
    const lost = {
      summary: "The agent stopped the batch",
      detail: "It gave up.",
      fix: "Repair it.",
    };
    const problem = agentProblem(lost, [failedTest], limits);
    expect(problem.detail.split("\n\n")).toEqual([
      "It gave up.",
      "The tests (pnpm test) failed, 5 minutes after the check started.\nsidebar.test.ts > counts rows\nAssertionError: expected 2 to be 3\n1 more test failed.",
    ]);
    expect(problem).toMatchObject({
      fix: "Repair it.",
      checkId: "run",
      output: failedTest.message,
    });
  });

  it("says that the failed tests failed again alone", () => {
    const again = failure({ ...run("exit", [0], 1), retry: true }, { error: "Error: no" });
    expect(agentProblem({ summary: "", detail: "Gone." }, [again], limits).detail).toContain(
      "failed. Cake ran only the failed tests again, and they failed again after 60 seconds.\nError: no",
    );
  });

  it("does not call a crash a failed test when the agent is lost", () => {
    const crash = failure(run("crash", [0, 1, 2, 3], 5), { reason: "crash" });
    expect(agentProblem({ summary: "", detail: "Gone." }, [crash], limits).detail).toContain(
      "The last check gave no result. A program in the check crashed",
    );
  });

  it("does not say that nothing failed when somebody stops a repair", () => {
    expect(stoppedProblem("user", [], [failedTest]).detail).toBe(
      "The user stopped this batch. Its check had failed before, and an agent had taken over the batch.\n\nBefore that, the tests (pnpm test) failed, 5 minutes after the check started.\nsidebar.test.ts > counts rows\nAssertionError: expected 2 to be 3\n1 more test failed.",
    );
  });

  it("says who stopped it on purpose, and what was running", () => {
    expect(stoppedProblem("agent", [run("stopped", [0, 1, 2, 3], 5)]).detail).toBe(
      "An agent stopped this batch. Nothing failed.\n\nThe tests (pnpm test) were running, 5 minutes after the check started.",
    );
    expect(stoppedProblem("user", []).detail).toBe("The user stopped this batch. Nothing failed.");
  });

  describe("with steps that ran at the same time", () => {
    const step = (
      command: string,
      result: NonNullable<MergeCheckRun["result"]>,
      ended: number,
      more: Partial<Parameters<typeof checkProblem>[0][0]> = {},
    ) =>
      failure(
        {
          ...run(result, [], ended),
          id: command,
          command,
          steps: [{ command, startedAt: 0 }],
          round: "round",
        },
        { reason: result as "exit", message: `Output of ${command}`, ...more },
      );
    const lint = step("pnpm lint", "exit", 2, { error: "src/a.ts: Unused variable" });
    const tests = step("pnpm test", "exit", 20, { failedTests: { names: ["a.test.ts > adds"] } });
    const types = step("pnpm typecheck", "timeout", 60);

    it("explains each step that failed, and points to the output of all", () => {
      const problem = checkProblem([lint, tests, types], limits);
      expect(problem.detail.split("\n\n").slice(1)).toEqual([
        "The lint check (pnpm lint) failed after 2 minutes.\nsrc/a.ts: Unused variable",
        "The tests (pnpm test) failed after 20 minutes.\na.test.ts > adds",
        "The type check (pnpm typecheck) gave no result: it was not finished after 60 minutes, which is its time limit.",
      ]);
      expect(problem).toMatchObject({
        checkId: "pnpm lint",
        otherCheckIds: ["pnpm test", "pnpm typecheck"],
        output: "Output of pnpm lint\n\nOutput of pnpm test\n\nOutput of pnpm typecheck",
      });
    });

    it("names all of them when the agent of the batch gives up", () => {
      const { detail, otherCheckIds } = agentProblem(
        { summary: "", detail: "Gone." },
        [lint, tests],
        limits,
      );
      expect(detail).toBe(
        "Gone.\n\nThe lint check (pnpm lint) failed after 2 minutes.\nsrc/a.ts: Unused variable\n\nThe tests (pnpm test) failed after 20 minutes.\na.test.ts > adds",
      );
      expect(otherCheckIds).toEqual(["pnpm test"]);
    });

    it("names every step that a stop ended", () => {
      const running = ["pnpm typecheck", "pnpm test"].map(
        (command) => step(command, "stopped", 5).run,
      );
      expect(stoppedProblem("user", running).detail).toBe(
        "The user stopped this batch. Nothing failed.\n\nThe type check (pnpm typecheck) was running, for 5 minutes. The tests (pnpm test) were running, for 5 minutes.",
      );
    });
  });
});

describe("what a stop means and what happens next", () => {
  const next = (
    problem: Partial<Parameters<typeof mergeStopText>[0]>,
    restart: MergeQueueRestart,
    repairing?: string[],
  ) =>
    mergeStopText(
      { summary: "", detail: "", ...problem },
      { waiting: ["A"], restart, ...(repairing ? { repairing } : null) },
    ).next;

  it.each<[MergeQueueRestart, string]>([
    [
      "project-chat",
      "Project Chat is told about this and can start the queue again. You don’t have to do anything.",
    ],
    ["user", "No batch starts by itself in this project, so start the queue again."],
    ["manager", "The merge manager decides when it starts again, or you start it yourself."],
    ["timer", "The queue starts again by itself, together with work that joined later."],
    ["whoever-wants", "It waits until you or Project Chat start the queue again."],
  ])("says how it starts again: %s", (restart, text) => {
    expect(next({}, restart)).toBe(text);
  });

  it("puts what only the user can do first", () => {
    expect(next({ fix: "Open the lid.", needsUser: true }, "project-chat")).toBe(
      "Open the lid. Then start the queue again, or ask Project Chat to.",
    );
  });

  it("names the session that repairs it", () => {
    expect(next({ fix: "Repair it." }, "user", ["Fix main"])).toBe(
      "“Fix main” is repairing this. No batch starts by itself in this project, so start the queue again after that.",
    );
    expect(next({ fix: "Repair it." }, "project-chat", [])).toBe(
      "Repair it. Project Chat is told about this and can have that done and start the queue again. You don’t have to do anything.",
    );
  });

  it("names sessions by title, also many of them, and what had merged", () => {
    expect(sessionTitles(["A", "B", "C"])).toBe("“A”, “B” and “C”");
    expect(sessionTitles(["A", "B", "C", "D", "E", "F", "G"])).toBe(
      "“A”, “B”, “C”, “D”, “E” and 2 more sessions",
    );
    expect(
      mergeStopText(
        { summary: "", detail: "", merged: ["A"] },
        { waiting: ["B", "C"], restart: "user" },
      ).work,
    ).toBe(
      "“A” had already merged. Nothing else was merged. “B” and “C” keep their places and wait.",
    );
  });
});
