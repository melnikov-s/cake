import { Schema } from "effect";

/** Batches that Cake remembers per repository. */
export const MERGE_HISTORY_LIMIT = 50;
/** Checks that one batch remembers. Finding one failing branch among many takes several. */
export const MERGE_BATCH_CHECK_LIMIT = 20;

const Milliseconds = Schema.Number;

/** Names of failed tests as the output itself printed them. */
export const FailedTests = Schema.Struct({
  names: Schema.Array(Schema.String),
  /** There can be more than these. */
  partial: Schema.optionalKey(Schema.Literal(true)),
});
export interface FailedTests extends Schema.Schema.Type<typeof FailedTests> {}

/** One run of a project's check command in a batch. */
export const MergeCheckRun = Schema.Struct({
  id: Schema.String,
  projectPath: Schema.String,
  /** What ran. To find a failure, only the project's command up to the step that failed. */
  command: Schema.String,
  /** `batch`: everything together. `target`: the target branch alone. `part`: some of the sessions,
   * to find the one that fails. */
  of: Schema.Literals(["batch", "target", "part"]),
  sessionIds: Schema.Array(Schema.String),
  startedAt: Milliseconds,
  endedAt: Schema.optionalKey(Milliseconds),
  /** `sleep`: it failed, and the computer slept while it ran. */
  result: Schema.optionalKey(
    Schema.Literals(["passed", "exit", "crash", "timeout", "sleep", "start", "stopped"]),
  ),
  /** From earlier runs of the same command. */
  estimate: Schema.optionalKey(Schema.Struct({ duration: Milliseconds, runs: Schema.Int })),
  /** Absent if Cake cannot tell the commands of the script apart. */
  steps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ command: Schema.String, startedAt: Schema.optionalKey(Milliseconds) }),
    ),
  ),
  failedTests: Schema.optionalKey(FailedTests),
  /** Cake keeps no output of a check that passed. */
  logPath: Schema.optionalKey(Schema.String),
});
export interface MergeCheckRun extends Schema.Schema.Type<typeof MergeCheckRun> {}

/** What keeps work from merging, as the queue shows it and as its history keeps it. */
export const MergeQueueProblem = Schema.Struct({
  /** A few words for a button. */
  summary: Schema.String,
  detail: Schema.String,
  /** Whom it is about. Absent if nobody has to repair anything. */
  cause: Schema.optionalKey(Schema.Literals(["target", "batch"])),
  /** The check that found it. */
  checkId: Schema.optionalKey(Schema.String),
  /** The failed check of the whole batch, if `checkId` is the one of the target alone. */
  batchCheckId: Schema.optionalKey(Schema.String),
});
export interface MergeQueueProblem extends Schema.Schema.Type<typeof MergeQueueProblem> {}

export const MergeBatchRecord = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  projectPaths: Schema.Array(Schema.String),
  targetBranch: Schema.String,
  startedBy: Schema.Literals(["timer", "user", "project-chat", "manager"]),
  /** A separate integration commit, not attributed to a session's branch. */
  repair: Schema.optionalKey(
    Schema.Struct({
      managerSessionId: Schema.String,
      reason: Schema.String,
      commit: Schema.String,
    }),
  ),
  startedAt: Milliseconds,
  /** Absent while it runs. */
  endedAt: Schema.optionalKey(Milliseconds),
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      projectPath: Schema.String,
      title: Schema.String,
      commit: Schema.String,
      /** `left`: it left the queue, or stayed in it, for a reason that is not in this batch. */
      outcome: Schema.optionalKey(Schema.Literals(["merged", "returned", "left"])),
      landedCommit: Schema.optionalKey(Schema.String),
      reason: Schema.optionalKey(Schema.String),
      checkId: Schema.optionalKey(Schema.String),
    }),
  ),
  checks: Schema.Array(MergeCheckRun),
  /** Why the whole batch ended without merging what was left of it. */
  problem: Schema.optionalKey(MergeQueueProblem),
});
export interface MergeBatchRecord extends Schema.Schema.Type<typeof MergeBatchRecord> {}

export const MergeCheckOutput = Schema.Struct({
  text: Schema.String,
  /** The output has more before this. */
  truncated: Schema.Boolean,
});
export interface MergeCheckOutput extends Schema.Schema.Type<typeof MergeCheckOutput> {}

export type CheckStepStatus = "waiting" | "running" | "passed" | "failed" | "stopped" | "not-run";

/** What is known about each step. A step ends when the next one starts, or with the check. */
export function checkSteps(run: MergeCheckRun) {
  const steps = run.steps ?? [];
  const last = steps.findLastIndex((step) => step.startedAt !== undefined);
  return steps.map(({ command, startedAt }, index) => {
    const endedAt =
      startedAt === undefined
        ? undefined
        : (steps.slice(index + 1).find((next) => next.startedAt !== undefined)?.startedAt ??
          run.endedAt);
    const status: CheckStepStatus =
      startedAt === undefined
        ? run.result === undefined
          ? "waiting"
          : "not-run"
        : index < last || run.result === "passed"
          ? "passed"
          : run.result === undefined
            ? "running"
            : run.result === "exit"
              ? "failed"
              : "stopped";
    return { command, status, startedAt, endedAt };
  });
}

/** The command that a failed check ended with, if Cake can tell. */
export const failedCommand = (run: MergeCheckRun | undefined) =>
  run && checkSteps(run).find((step) => step.status === "failed")?.command;
