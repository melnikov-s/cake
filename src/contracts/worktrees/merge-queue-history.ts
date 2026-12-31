import { Schema } from "effect";
import { UncheckedMerge } from "./fast-track";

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

/** What a step of the check command said about itself last. Cake has made it short and plain. */
export const MergeCheckReport = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  /** Only an http or https address. */
  link: Schema.optionalKey(Schema.Struct({ name: Schema.String, url: Schema.String })),
});
export interface MergeCheckReport extends Schema.Schema.Type<typeof MergeCheckReport> {}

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
      Schema.Struct({
        command: Schema.String,
        startedAt: Schema.optionalKey(Milliseconds),
        /** The file with the output of this step alone. */
        logPath: Schema.optionalKey(Schema.String),
        report: Schema.optionalKey(MergeCheckReport),
      }),
    ),
  ),
  failedTests: Schema.optionalKey(FailedTests),
  /** The first error in the output, if Cake recognizes one. */
  error: Schema.optionalKey(Schema.String),
  /** About how long the computer slept while it ran. Only with result `sleep`. */
  slept: Schema.optionalKey(Milliseconds),
  exitCode: Schema.optionalKey(Schema.Int),
  /** The output if the steps have no logs of their own: Cake cannot tell them apart, or the run is
   * from an older version, which also kept nothing of a run that passed. */
  logPath: Schema.optionalKey(Schema.String),
  /** In place of those of the steps, if Cake cannot tell them apart. */
  report: Schema.optionalKey(MergeCheckReport),
});
export interface MergeCheckRun extends Schema.Schema.Type<typeof MergeCheckRun> {}

/** What keeps work from merging, as the queue shows it and as its history keeps it. */
export const MergeQueueProblem = Schema.Struct({
  /** A few words for a button. */
  summary: Schema.String,
  /** Why it stopped, and how that happened, in plain words. Says so if the cause is unknown. */
  detail: Schema.String,
  /** What failed in the check, in words. The view shows the steps of the check in its place. */
  failure: Schema.optionalKey(Schema.String),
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

/** A step of the check that had not passed on what the user merged. */
export const SkippedStep = Schema.Struct({
  projectPath: Schema.String,
  command: Schema.String,
  status: Schema.Literals(["failed", "unfinished"]),
  failedTests: Schema.optionalKey(FailedTests),
});
export interface SkippedStep extends Schema.Schema.Type<typeof SkippedStep> {}

/** A repair that an earlier batch did not merge, and what this batch does with it. */
const CarriedRepair = Schema.Struct({
  batchId: Schema.String,
  /** The merge manager or the agent that made it. */
  sessionId: Schema.String,
  reason: Schema.String,
  /** The repair is what `commit` changes on top of `from`. */
  from: Schema.String,
  commit: Schema.String,
  /** The work that it needs: without one of these sessions, unless that has merged, it is left out. */
  sessionIds: Schema.Array(Schema.String),
  /** Where it is in this batch. */
  applied: Schema.optionalKey(Schema.Struct({ onto: Schema.String, commit: Schema.String })),
  /** Why this batch goes on without it. */
  problem: Schema.optionalKey(Schema.String),
  /** Only because work that it needs is not there. It comes along once that is back. */
  waits: Schema.optionalKey(Schema.Literal(true)),
});
export interface CarriedRepair extends Schema.Schema.Type<typeof CarriedRepair> {}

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
  /** All that was repaired in this batch and has not merged, as one change. */
  openRepair: Schema.optionalKey(
    Schema.Struct({
      /** The merge manager, or the last agent. */
      managerSessionId: Schema.String,
      reason: Schema.String,
      /** The combined commit of the batch, without any repair. */
      from: Schema.String,
      commit: Schema.String,
      /** The work that it needs. Other work of the batch can have joined later. */
      sessionIds: Schema.Array(Schema.String),
    }),
  ),
  /** Open repairs of earlier batches for work of this one, oldest first. */
  carriedRepairs: Schema.optionalKey(Schema.Array(CarriedRepair)),
  /** The user's merge stopped because a repair did not fit, so the next one leaves it out. */
  repairMisfit: Schema.optionalKey(Schema.Literal(true)),
  /** What would merge: every session, with the repair that was handed over, and all its steps. */
  combined: Schema.optionalKey(
    Schema.Struct({
      commit: Schema.String,
      steps: Schema.Array(Schema.Struct({ projectPath: Schema.String, command: Schema.String })),
    }),
  ),
  /** The user chose to merge without the rest of the check. The sessions say what did merge. */
  mergedNow: Schema.optionalKey(
    Schema.Struct({
      /** Where the user asked for it. */
      by: Schema.Literals(["user", "project-chat", "manager"]),
      /** Empty if the project has no check command, or if every step had passed. */
      skipped: Schema.Array(SkippedStep),
      /** Holds that the user overrode. */
      holds: Schema.optionalKey(
        Schema.Array(Schema.Struct({ sessionId: Schema.String, reason: Schema.String })),
      ),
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
      /** It waited while the batch ran, and joined it then. */
      joinedAt: Schema.optionalKey(Milliseconds),
      /** Who added it. Absent if Cake let it join after a repair. */
      addedBy: Schema.optionalKey(Schema.Literals(["user", "agent"])),
    }),
  ),
  checks: Schema.Array(MergeCheckRun),
  /** Why the whole batch ended without merging what was left of it. */
  problem: Schema.optionalKey(MergeQueueProblem),
});
/** What one repository merged through its queue, and past it. Each list is newest first. */
export const MergeHistory = Schema.Struct({
  batches: Schema.Array(MergeBatchRecord),
  outside: Schema.Array(UncheckedMerge),
});
export interface MergeHistory extends Schema.Schema.Type<typeof MergeHistory> {}
export interface MergeBatchRecord extends Schema.Schema.Type<typeof MergeBatchRecord> {}

/** Every session that Cake gave this batch, oldest first. */
export const agentsOf = ({ agent, earlierAgents = [] }: MergeBatchRecord) =>
  agent ? [...earlierAgents, agent] : earlierAgents;

/** One step of a run, by its position there. */
export const MergeCheckLogTarget = Schema.Struct({
  checkId: Schema.NonEmptyString,
  step: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export interface MergeCheckLogTarget extends Schema.Schema.Type<typeof MergeCheckLogTarget> {}

/** A part of a step's output. */
export const MergeCheckOutput = Schema.Struct({
  /** Its place in the whole output, in bytes. There is more before it unless `from` is 0. */
  from: Schema.Int,
  to: Schema.Int,
  text: Schema.String,
  /** The log does not exist any more. */
  missing: Schema.optionalKey(Schema.Literal(true)),
});
export interface MergeCheckOutput extends Schema.Schema.Type<typeof MergeCheckOutput> {}

/** Where the output of a step is. */
export const logPathOf = (run: MergeCheckRun, step: number) =>
  run.steps?.[step]?.logPath ?? run.logPath;

/** `kept`: it did not run, because an earlier result still counts. */
export type CheckStepStatus =
  | "waiting"
  | "running"
  | "passed"
  | "failed"
  | "stopped"
  | "not-run"
  | "kept";

/** What is known about each step. A step ends when the next one starts, or with the check. */
export function checkSteps(run: MergeCheckRun) {
  const steps = run.steps ?? [];
  const last = steps.findLastIndex((step) => step.startedAt !== undefined);
  return steps.map(({ command, startedAt, report }, index) => {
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
    return { command, status, startedAt, endedAt, report };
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
  /** The same for a step before it starts, while it runs and after it ended. */
  readonly key: string;
  readonly command: string;
  readonly status: CheckStepStatus;
  readonly startedAt?: number | undefined;
  readonly endedAt?: number | undefined;
  readonly report?: MergeCheckReport | undefined;
  /** The run it is in, and its position there. Absent if no run has started it. */
  readonly run?: MergeCheckRun;
  readonly position?: number;
  /** The run ended in this step. */
  readonly last?: boolean;
  /** Why it did not run. */
  readonly kept?: MergeStepDecision;
}

/** The steps of one run. If Cake cannot tell them apart, the whole command is one. */
function stepsOfRun(run: MergeCheckRun): ReadonlyArray<Omit<CheckStep, "key">> {
  const { command, startedAt, report } = run;
  const whole = { command, startedAt, ...(report ? { report } : null) };
  const steps = checkSteps(run.steps?.length ? run : { ...run, steps: [whole] });
  const last = steps.findLastIndex((step) => step.startedAt !== undefined);
  return steps.map((step, position) => ({ ...step, run, position, last: position === last }));
}

/** What is known about each step of a check. `over`: nothing of its batch runs any more. */
export function stepsOfCheck(
  runs: readonly [MergeCheckRun, ...MergeCheckRun[]],
  over: boolean,
): ReadonlyArray<CheckStep> {
  const last = runs[runs.length - 1]!;
  const waits = !over && (last.result === undefined || last.result === "passed");
  const kept = runs.flatMap((run) =>
    (run.decisions ?? []).filter((decision) => decision.command === undefined),
  );
  const steps: ReadonlyArray<Omit<CheckStep, "key">> = [
    ...kept.map((kept) => ({ command: kept.step, status: "kept" as const, kept })),
    ...runs.flatMap((run) =>
      // In older versions, what sets up the shell of a step beside others was a step before it.
      run.round === undefined || run.retry || run.next
        ? stepsOfRun(run)
        : stepsOfRun(run).slice(-1),
    ),
    ...(last.next ?? []).map((command) => ({
      command,
      status: waits ? ("waiting" as const) : ("not-run" as const),
    })),
  ];
  const { id, round, retry } = runs[0];
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const count = (seen.get(step.command) ?? 0) + 1;
    seen.set(step.command, count);
    return { ...step, key: [retry ? id : (round ?? id), step.command, count].join("\0") };
  });
}

/** What nobody could rely on if a batch merged as it stands: a result counts for its commit only. */
export function skippedSteps({
  combined,
  checks,
}: Pick<MergeBatchRecord, "combined" | "checks">): ReadonlyArray<SkippedStep> {
  if (!combined) return [];
  const groups = groupRuns(checks.filter((run) => run.commit === combined.commit));
  return combined.steps.flatMap(({ projectPath, command }) => {
    let skipped: SkippedStep | undefined = { projectPath, command, status: "unfinished" };
    for (const runs of groups) {
      if (runs[0].projectPath !== projectPath) continue;
      const decision = runs
        .flatMap((run) => run.decisions ?? [])
        .find((item) => item.step === command);
      if (decision && decision.command === undefined) {
        skipped = undefined;
        continue;
      }
      const ran = decision?.command ?? command;
      for (const run of runs) {
        for (const step of stepsOfCheck([run], true)) {
          if (step.command !== ran) continue;
          if (step.status === "passed") skipped = undefined;
          else if (step.status === "failed")
            skipped = {
              projectPath,
              command,
              status: "failed",
              ...(run.failedTests ? { failedTests: run.failedTests } : null),
            };
        }
      }
    }
    return skipped ?? [];
  });
}

/** Whether the user merged this without everything that the check would have shown. */
export const mergedUnchecked = ({ mergedNow, combined }: MergeBatchRecord) =>
  mergedNow !== undefined && (mergedNow.skipped.length > 0 || !combined?.steps.length);

/** What failed when all of this work was last checked together, at these commits. */
export function failedBefore(
  batches: ReadonlyArray<MergeBatchRecord>,
  sessions: ReadonlyArray<{ readonly sessionId: string; readonly commit: string }>,
) {
  const last = batches.find(
    (batch) =>
      batch.checks.length > 0 &&
      sessions.every(({ sessionId, commit }) =>
        batch.sessions.some((item) => item.sessionId === sessionId && item.commit === commit),
      ),
  );
  return last ? skippedSteps(last).filter(({ status }) => status === "failed") : [];
}

/**
 * The repairs that were handed over for any of the chosen work and have not merged, newest first.
 * `open` is what a repair was made with that has not merged since, and `missing` what of that is
 * not chosen.
 */
export function openRepairs(
  batches: ReadonlyArray<MergeBatchRecord>,
  chosen: ReadonlySet<string>,
  hasMerged: (sessionId: string) => boolean = () => false,
) {
  const merged = new Set<string>();
  const newer: MergeBatchRecord[] = [];
  return batches.flatMap((batch) => {
    for (const { sessionId, outcome } of batch.sessions)
      if (outcome === "merged") merged.add(sessionId);
    const repair = batch.openRepair;
    if (!repair) return [];
    const open = repair.sessionIds.filter((id) => !merged.has(id) && !hasMerged(id));
    const has = ({ sessions, carriedRepairs = [] }: MergeBatchRecord) =>
      open.every((id) => sessions.some((session) => session.sessionId === id)) &&
      !carriedRepairs.some((item) => item.batchId === batch.id && item.waits);
    // A later batch with all of this work has its repair, or needed another one. If some of it left
    // that batch, the repair still waits.
    const isReplaced = newer.some(has);
    newer.push(batch);
    if (isReplaced || !open.some((id) => chosen.has(id))) return [];
    const missing = batch.sessions.filter(
      ({ sessionId }) => open.includes(sessionId) && !chosen.has(sessionId),
    );
    return [{ batch, repair, open, missing }];
  });
}

/**
 * The last repair for waiting work that the user merges without a check. `missing` waits too, and
 * the repair needs it. Whether work that does not wait any more matters, the user decides.
 */
export function repairFor(
  batches: ReadonlyArray<MergeBatchRecord>,
  waiting: ReadonlyArray<{ readonly sessionId: string; readonly commit: string }>,
  chosen: ReadonlySet<string>,
) {
  const waits = ({ sessionId, commit }: MergeBatchRecord["sessions"][number]) =>
    waiting.some((item) => item.sessionId === sessionId && item.commit === commit);
  const hasChosen = ({ sessions }: MergeBatchRecord) =>
    sessions.some((session) => chosen.has(session.sessionId) && waits(session));
  if (batches.find(hasChosen)?.repairMisfit) return undefined;
  const last = openRepairs(batches, chosen).find(({ batch }) => hasChosen(batch));
  return last && { repair: last.repair, missing: last.missing.filter(waits) };
}
