import { Schema } from "effect";

/** Batches that Cake remembers per repository. */
export const MERGE_HISTORY_LIMIT = 50;
/** Runs that one batch remembers. One check has a run for each step that ran beside others. */
export const MERGE_BATCH_CHECK_LIMIT = 100;

const Milliseconds = Schema.Number;

/** Names of failed tests as the output itself printed them. */
export const FailedTests = Schema.Struct({
  names: Schema.Array(Schema.String),
  /** There can be more than these. */
  partial: Schema.optionalKey(Schema.Literal(true)),
});
export interface FailedTests extends Schema.Schema.Type<typeof FailedTests> {}

/**
 * How the agent of a batch lets a step count on a commit without running all of it there. The rest
 * of it is a result for another commit, or for an earlier run on the same one.
 */
export const MergeStepDecision = Schema.Struct({
  /** The step of the project's check command. */
  step: Schema.String,
  /** The commit whose result counts for what does not run again. */
  from: Schema.String,
  /** What ran in its place. Absent if nothing did. */
  command: Schema.optionalKey(Schema.String),
  reason: Schema.String,
});
export interface MergeStepDecision extends Schema.Schema.Type<typeof MergeStepDecision> {}

/** One run of a project's check command in a batch. */
export const MergeCheckRun = Schema.Struct({
  id: Schema.String,
  projectPath: Schema.String,
  /** What ran. It leaves out steps of the project's command that count already. */
  command: Schema.String,
  /** `batch`: everything together, as it would merge. Only batches of older versions have the others:
   * they looked for a failing session on the `target` branch alone and on a `part` of the batch. */
  of: Schema.Literals(["batch", "target", "part"]),
  /** The exact commit that it ran on. Its result says nothing about any other. */
  commit: Schema.optionalKey(Schema.String),
  /** Only the tests that had just failed on this commit. */
  retry: Schema.optionalKey(Schema.Literal(true)),
  /** The same for all runs of one check that has steps beside each other. Each of those steps is a
   * run of its own, with its own output and result. */
  round: Schema.optionalKey(Schema.String),
  /** The steps that start together once this run passed. */
  next: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Steps that this run did not repeat completely, although this commit never passed them. */
  decisions: Schema.optionalKey(Schema.Array(MergeStepDecision)),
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
  /** The first error in the output, if Cake recognizes one. */
  error: Schema.optionalKey(Schema.String),
  /** About how long the computer slept while it ran. Only with result `sleep`. */
  slept: Schema.optionalKey(Milliseconds),
  /** Cake keeps no output of a check that passed. */
  logPath: Schema.optionalKey(Schema.String),
});
export interface MergeCheckRun extends Schema.Schema.Type<typeof MergeCheckRun> {}

/** What keeps work from merging, as the queue shows it and as its history keeps it. */
export const MergeQueueProblem = Schema.Struct({
  /** A few words for a button. */
  summary: Schema.String,
  /** Why it stopped, and how that happened, in plain words. Says so if the cause is unknown. */
  detail: Schema.String,
  /** What has to happen before it can go on. Absent if it is enough to start again. */
  fix: Schema.optionalKey(Schema.String),
  /** Only the user can do that. */
  needsUser: Schema.optionalKey(Schema.Literal(true)),
  /** After that the queue goes on by itself. Otherwise somebody has to start it. */
  resumes: Schema.optionalKey(Schema.Literal(true)),
  /** Titles of the sessions of this batch that had merged before. Absent if Cake can't tell. */
  merged: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The end of what the check printed, and where all of it is. */
  output: Schema.optionalKey(Schema.String),
  /** Whom it is about. Absent if nobody has to repair anything. */
  cause: Schema.optionalKey(Schema.Literals(["target", "batch"])),
  /** The check that found it. */
  checkId: Schema.optionalKey(Schema.String),
  /** Runs of other steps that failed beside it. */
  otherCheckIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface MergeQueueProblem extends Schema.Schema.Type<typeof MergeQueueProblem> {}

const MergeBatchAgent = Schema.Struct({
  sessionId: Schema.String,
  worktreePath: Schema.String,
  startedAt: Milliseconds,
  /** The failure that it got the batch with, in a few words. */
  failure: Schema.optionalKey(Schema.String),
  /** Cake resolved it once it had nothing to decide. If it is open again, the user wanted that. */
  closed: Schema.optionalKey(Schema.Literal(true)),
});

export const MergeBatchRecord = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  projectPaths: Schema.Array(Schema.String),
  targetBranch: Schema.String,
  startedBy: Schema.Literals(["timer", "user", "project-chat", "manager"]),
  /** The session that Cake gave the batch after its check failed. Only this one decides about it. */
  agent: Schema.optionalKey(MergeBatchAgent),
  /** The sessions that had the batch before `agent`, oldest first, with their part of what merges. */
  earlierAgents: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...MergeBatchAgent.fields,
        repair: Schema.optionalKey(Schema.Struct({ reason: Schema.String, commit: Schema.String })),
      }),
    ),
  ),
  /** What failed and then passed on the same commit: tests by their names, or else a command. */
  unreliable: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A separate integration commit, not attributed to a session's branch. */
  repair: Schema.optionalKey(
    Schema.Struct({
      /** The merge manager, or the agent of the batch. */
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

/** Every session that Cake gave this batch, oldest first. */
export const agentsOf = ({ agent, earlierAgents = [] }: MergeBatchRecord) =>
  agent ? [...earlierAgents, agent] : earlierAgents;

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

/** The runs of a batch by check, in their order. */
export function groupRuns(runs: ReadonlyArray<MergeCheckRun>) {
  const checks = new Map<string, [MergeCheckRun, ...MergeCheckRun[]]>();
  for (const run of runs) {
    const key = run.round === undefined || run.retry ? run.id : run.round;
    const check = checks.get(key);
    if (check) check.push(run);
    else checks.set(key, [run]);
  }
  return [...checks.values()];
}

export interface CheckStep {
  readonly command: string;
  readonly status: CheckStepStatus;
  readonly startedAt?: number | undefined;
  readonly endedAt?: number | undefined;
  /** The run of this step alone, if it ran beside others. */
  readonly run?: MergeCheckRun;
}

/** What is known about each step of a check. `over`: nothing of its batch runs any more. */
export function stepsOfCheck(
  runs: readonly [MergeCheckRun, ...MergeCheckRun[]],
  over: boolean,
): ReadonlyArray<CheckStep> {
  if (runs[0].round === undefined || runs[0].retry) return checkSteps(runs[0]);
  const last = runs[runs.length - 1]!;
  const waits = !over && (last.result === undefined || last.result === "passed");
  return [
    ...runs.flatMap((run): ReadonlyArray<CheckStep> => {
      if (run.next) return checkSteps(run);
      const { result, startedAt, endedAt, steps, command } = run;
      const status =
        result === undefined
          ? "running"
          : result === "passed"
            ? "passed"
            : result === "exit"
              ? "failed"
              : "stopped";
      // What sets up the shell runs before it again.
      return [{ command: steps?.at(-1)?.command ?? command, status, startedAt, endedAt, run }];
    }),
    ...(last.next ?? []).map((command): CheckStep => ({
      command,
      status: waits ? "waiting" : "not-run",
    })),
  ];
}
