import { stripVTControlCharacters } from "node:util";
import {
  Clock,
  Effect,
  FileSystem,
  type PlatformError,
  Schedule,
  Stream,
  SubscriptionRef,
} from "effect";
import {
  failedBefore,
  MERGE_BATCH_CHECK_LIMIT,
  agentsOf,
  groupRuns,
  skippedSteps,
  type CarriedRepair,
  type MergeBatchRecord,
  checkSteps,
  logPathOf,
  type MergeCheckLogTarget,
  type MergeCheckOutput,
  type MergeCheckReport,
  type MergeCheckRun,
} from "../../contracts/worktrees/merge-queue-history";
import { readLogPart, withoutSqliteWarning } from "../../services/worktrees/log-tail";
import {
  interruptedBatch,
  MergeQueueStorage,
  type MergeQueueDocument,
  type RunningMergeBatch,
} from "../../services/storage/MergeQueueStorage";
import { repositoryOf } from "./mergeQueueRepository";

/** Keeps what each batch did. A failed save never changes what the queue merges. */

/** The view reads a long log in parts of this size, from its end. */
const OUTPUT_BYTES = 128 * 1_024;

const sameItems = (before: ReadonlyArray<unknown>, after: ReadonlyArray<unknown>) =>
  before.length === after.length && before.every((item, index) => item === after[index]);

/** What a project's repository merged, which other projects can share. */
export const observeBatches = Effect.fn("MergeBatchHistory.observeBatches")(function* (
  projectPath: string,
) {
  const repository = yield* repositoryOf(projectPath);
  return SubscriptionRef.changes((yield* MergeQueueStorage).state).pipe(
    Stream.map(({ batches, outside }) => ({
      batches: batches.filter((batch) => batch.repository === repository),
      outside: outside.filter((merge) => merge.repository === repository),
    })),
    Stream.changesWith(
      (before, after) =>
        sameItems(before.batches, after.batches) && sameItems(before.outside, after.outside),
    ),
  );
});

/** The batch that Cake gave this session, running or ended, also if another session has it now. */
export const batchOfAgent = Effect.fn("MergeBatchHistory.batchOfAgent")(function* (
  sessionId: string,
) {
  const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  return batches.find((batch) => agentsOf(batch).some((agent) => agent.sessionId === sessionId));
});

/** Only the history knows the path of a log. `over`: the step writes nothing more. */
const logOf = Effect.fn("MergeBatchHistory.logOf")(function* ({
  checkId,
  step,
}: MergeCheckLogTarget) {
  const run = (yield* SubscriptionRef.get((yield* MergeQueueStorage).state)).batches
    .flatMap((batch) => batch.checks)
    .find((item) => item.id === checkId);
  const status = run && checkSteps(run)[step]?.status;
  return {
    path: run && logPathOf(run, step),
    over:
      run === undefined ||
      run.endedAt !== undefined ||
      (status !== undefined && status !== "waiting" && status !== "running"),
  };
});

const missing: MergeCheckOutput = { from: 0, to: 0, text: "", missing: true };
const readPart = Effect.fn("MergeBatchHistory.readPart")(function* (
  path: string,
  range: Parameters<typeof readLogPart>[2],
): Effect.fn.Return<MergeCheckOutput, PlatformError.PlatformError, FileSystem.FileSystem> {
  const { text, ...place } = yield* readLogPart(
    yield* FileSystem.FileSystem,
    path,
    range,
    OUTPUT_BYTES,
  );
  return { ...place, text: withoutSqliteWarning(stripVTControlCharacters(text)) };
});

/** The end of a step's output, and then what the step adds to it until it ends. */
export const observeOutput = (target: MergeCheckLogTarget) =>
  Stream.suspend(() => {
    let after: number | undefined;
    const look = Effect.gen(function* () {
      const { path, over } = yield* logOf(target);
      const part = path
        ? yield* readPart(path, after === undefined ? {} : { after }).pipe(
            Effect.orElseSucceed(() => missing),
          )
        : over
          ? missing
          : undefined;
      const isNew = part !== undefined && (after === undefined || part.missing || part.to > after);
      if (part) after = part.to;
      return { parts: isNew ? [part] : [], over };
    });
    return Stream.fromEffectSchedule(look, Schedule.spaced("1 second")).pipe(
      Stream.takeUntil(({ over }) => over),
      Stream.flatMap(({ parts }) => Stream.fromIterable(parts)),
    );
  });

/** What comes right before a part of a step's output. */
export const readOutput = Effect.fn("MergeBatchHistory.readOutput")(function* (
  target: MergeCheckLogTarget,
  before: number,
) {
  const { path } = yield* logOf(target);
  if (!path) return missing;
  return yield* readPart(path, { before }).pipe(Effect.orElseSucceed(() => missing));
});

type Session = MergeBatchRecord["sessions"][number];
const DETAIL_LIMIT = 4_000;
const ESTIMATE_RUNS = 5;

const update = Effect.fn("MergeBatchHistory.update")(function* (
  change: (document: MergeQueueDocument) => MergeQueueDocument,
) {
  yield* (yield* MergeQueueStorage)
    .update(change)
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Merge queue history was not saved", { message: error.message }),
      ),
    );
});
const save = (
  change: (batches: ReadonlyArray<MergeBatchRecord>) => ReadonlyArray<MergeBatchRecord>,
) => update((document) => ({ ...document, batches: change(document.batches) }));
const change = (id: string, next: (batch: MergeBatchRecord) => MergeBatchRecord) =>
  save((batches) => batches.map((batch) => (batch.id === id ? next(batch) : batch)));

/** From here until `end`, another run of Cake goes on with the batch, if it has `running`. */
export const begin = (record: MergeBatchRecord, running: RunningMergeBatch | undefined) =>
  update((document) => ({
    ...document,
    batches: [record, ...document.batches],
    running: running ? [...document.running, running] : document.running,
  }));

/** No other run of Cake goes on with the batch. Then its work waits in the queue again. */
export const forgetRunning = (batchId: string) =>
  update((document) =>
    document.running.some((batch) => batch.batchId === batchId)
      ? { ...document, running: document.running.filter((batch) => batch.batchId !== batchId) }
      : document,
  );

/** Keeps what another run of Cake needs to go on with a batch. */
export const saveRunning = Effect.fn("MergeBatchHistory.saveRunning")(function* (
  batchId: string,
  next: (batch: RunningMergeBatch) => RunningMergeBatch,
) {
  yield* (yield* MergeQueueStorage).update((document) => ({
    ...document,
    running: document.running.map((batch) => (batch.batchId === batchId ? next(batch) : batch)),
  }));
});

/** Ends a batch that another run of Cake had begun and this one does not go on with. */
export const interrupt = Effect.fn("MergeBatchHistory.interrupt")(function* (batchId: string) {
  const now = yield* Clock.currentTimeMillis;
  yield* update((document) => ({
    ...document,
    batches: document.batches.map((batch) =>
      batch.id === batchId ? interruptedBatch(batch, now) : batch,
    ),
    running: document.running.filter((batch) => batch.batchId !== batchId),
  }));
});

/** Undefined if the batch goes on without the one before. */
export const recordRepair = (id: string, repair: MergeBatchRecord["repair"] | undefined) =>
  change(id, ({ repair: _previous, ...batch }) => ({ ...batch, ...(repair ? { repair } : null) }));

type EarlierAgent = NonNullable<MergeBatchRecord["earlierAgents"]>[number];
/** The agent gives the batch up to a new one. Its repair stays its own. */
export const replaceAgent = (id: string) =>
  change(id, ({ agent, repair, ...batch }) => ({
    ...batch,
    earlierAgents: [
      ...(batch.earlierAgents ?? []),
      ...(agent
        ? [
            {
              ...agent,
              ...(repair ? { repair: { reason: repair.reason, commit: repair.commit } } : null),
            },
          ]
        : []),
    ],
  }));
/** Cake resolved this agent of the batch. */
export const markClosed = (id: string, sessionId: string) =>
  change(id, ({ agent, earlierAgents, ...batch }) => {
    const mark = <A extends { readonly sessionId: string }>(item: A) =>
      item.sessionId === sessionId ? { ...item, closed: true as const } : item;
    return {
      ...batch,
      ...(earlierAgents ? { earlierAgents: earlierAgents.map(mark) } : null),
      ...(agent ? { agent: mark(agent) } : null),
    };
  });
/** Where the repair of an earlier agent is now. Undefined if the batch lost it. */
export const moveRepair = (id: string, sessionId: string, repair: EarlierAgent["repair"]) =>
  change(id, (batch) => ({
    ...batch,
    earlierAgents: (batch.earlierAgents ?? []).map((agent) => {
      if (agent.sessionId !== sessionId) return agent;
      const { repair: _previous, ...rest } = agent;
      return { ...rest, ...(repair ? { repair } : null) };
    }),
  }));

/** What this batch did with a repair of an earlier one. */
export const settleCarried = (
  id: string,
  from: string,
  outcome: Pick<CarriedRepair, "applied" | "problem" | "waits">,
) =>
  change(id, (batch) => ({
    ...batch,
    carriedRepairs: (batch.carriedRepairs ?? []).map((item) => {
      if (item.batchId !== from) return item;
      const { applied: _applied, problem: _problem, waits: _waits, ...rest } = item;
      return {
        ...rest,
        ...outcome,
        ...(outcome.problem ? { problem: outcome.problem.slice(0, DETAIL_LIMIT) } : null),
      };
    }),
  }));

/** The user's merge stopped because of a repair, and the next one leaves it out. */
export const recordMisfit = (id: string) =>
  change(id, (batch) => ({ ...batch, repairMisfit: true }));

/** Undefined if nothing that was repaired is left to merge. */
export const recordOpenRepair = (id: string, openRepair: MergeBatchRecord["openRepair"]) =>
  change(id, ({ openRepair: _previous, ...batch }) => ({
    ...batch,
    ...(openRepair ? { openRepair } : null),
  }));

export const recordCombined = (
  id: string,
  combined: NonNullable<MergeBatchRecord["combined"]>,
  openRepair: MergeBatchRecord["openRepair"],
) =>
  change(id, ({ openRepair: _previous, ...batch }) => ({
    ...batch,
    combined,
    ...(openRepair ? { openRepair } : null),
  }));

/** Saved before the merge, so that it is known also if Cake ends in the middle of it. */
export const recordMergedNow = (
  id: string,
  by: NonNullable<MergeBatchRecord["mergedNow"]>["by"],
  holds: NonNullable<NonNullable<MergeBatchRecord["mergedNow"]>["holds"]>,
) =>
  save((batches) => {
    const batch = batches.find((item) => item.id === id);
    if (!batch) return batches;
    const before = batch.checks.length ? [] : failedBefore(batches, batch.sessions);
    const skipped = skippedSteps(batch).map(
      (step) =>
        before.find(
          (item) => item.command === step.command && item.projectPath === step.projectPath,
        ) ?? step,
    );
    if (!skipped.length && !holds.length && batch.combined?.steps.length) return batches;
    const mergedNow = { by, skipped, ...(holds.length ? { holds } : null) };
    return batches.map((item) => (item === batch ? { ...batch, mergedNow } : item));
  });

/** Undefined takes back one that could not start. */
export const recordAgent = (id: string, agent: MergeBatchRecord["agent"] | undefined) =>
  change(id, ({ agent: _previous, ...batch }) => ({ ...batch, ...(agent ? { agent } : null) }));

/** Failures that went away on the same commit. */
export const recordUnreliable = (id: string, names: ReadonlyArray<string>) =>
  change(id, (batch) => ({
    ...batch,
    unreliable: [...new Set([...(batch.unreliable ?? []), ...names])],
  }));

export const settle = (
  batchId: string,
  sessionId: string,
  outcome: Pick<Session, "outcome" | "landedCommit" | "reason" | "checkId">,
) =>
  change(batchId, (batch) => ({
    ...batch,
    sessions: batch.sessions.map(({ reason, ...session }) =>
      session.sessionId === sessionId
        ? {
            ...session,
            ...outcome,
            ...(outcome.reason ? { reason: outcome.reason.slice(0, DETAIL_LIMIT) } : null),
          }
        : { ...session, ...(reason === undefined ? null : { reason }) },
    ),
  }));

/** Waiting work is in this running batch now. Work that had left it before is there only once. */
export const join = Effect.fn("MergeBatchHistory.join")(function* (
  batchId: string,
  sessions: ReadonlyArray<Omit<Session, "joinedAt">>,
  /** Repairs of earlier batches that the batch takes along, or leaves out, because of this work. */
  carried: ReadonlyArray<CarriedRepair> = [],
) {
  const joinedAt = yield* Clock.currentTimeMillis;
  yield* change(batchId, (batch) => ({
    ...batch,
    projectPaths: [
      ...new Set([...batch.projectPaths, ...sessions.map(({ projectPath }) => projectPath)]),
    ],
    ...(carried.length
      ? {
          carriedRepairs: [
            ...(batch.carriedRepairs ?? []).filter((item) =>
              carried.every(({ batchId }) => batchId !== item.batchId),
            ),
            ...carried,
          ],
        }
      : null),
    sessions: [
      ...batch.sessions.filter((item) =>
        sessions.every(({ sessionId }) => sessionId !== item.sessionId),
      ),
      ...sessions.map((session) => ({ ...session, joinedAt })),
    ],
  }));
});

/** Says why work left a batch that still runs. Without `batchId`, any batch that has it. */
export const leave = (
  repository: string,
  sessionId: string,
  outcome: Pick<Session, "outcome" | "reason">,
  batchId?: string,
) =>
  save((batches) =>
    batches.map((batch) =>
      batch.repository === repository &&
      batch.endedAt === undefined &&
      (batchId === undefined || batch.id === batchId)
        ? {
            ...batch,
            sessions: batch.sessions.map((session) =>
              session.sessionId === sessionId && !session.outcome
                ? { ...session, ...outcome }
                : session,
            ),
          }
        : batch,
    ),
  );

/**
 * All of this work is in the target now. One save, and it corrects batches that ended before.
 * Returns the sessions whose merge was not on record yet.
 */
export const recordMerged = Effect.fn("MergeBatchHistory.recordMerged")(function* (
  merged: ReadonlyArray<{
    readonly sessionId: string;
    readonly commit: string;
    readonly landedCommit: string | undefined;
  }>,
) {
  let recorded: string[] = [];
  const mark = (batches: ReadonlyArray<MergeBatchRecord>) => {
    recorded = [];
    return merged.reduce((current, { sessionId, commit, landedCommit }) => {
      const isIt = (session: Session) =>
        session.sessionId === sessionId && session.commit === commit;
      const last = current.find(({ sessions }) => sessions.some(isIt));
      if (!last || last.sessions.find(isIt)?.outcome === "merged") return current;
      recorded.push(sessionId);
      return current.map((batch) =>
        batch === last
          ? {
              ...batch,
              sessions: batch.sessions.map((session) => {
                if (!isIt(session)) return session;
                // Why it had left the batch before does not count any more.
                const { reason: _, ...rest } = session;
                return {
                  ...rest,
                  outcome: "merged" as const,
                  ...(landedCommit ? { landedCommit } : null),
                };
              }),
            }
          : batch,
      );
    }, batches);
  };
  const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  if (mark(batches) !== batches) yield* save(mark);
  return recorded;
});

export const recordOf = Effect.fn("MergeBatchHistory.recordOf")(function* (batchId: string) {
  return (yield* SubscriptionRef.get((yield* MergeQueueStorage).state)).batches.find(
    (batch) => batch.id === batchId,
  );
});
/** Titles of the sessions that this batch has merged so far. */
export const mergedIn = (batchId: string) =>
  recordOf(batchId).pipe(
    Effect.map((batch) =>
      (batch?.sessions ?? []).flatMap(({ outcome, title }) =>
        outcome === "merged" ? [title] : [],
      ),
    ),
  );
/** What ended because somebody stopped the batch. Several runs if steps ran at the same time. */
export const stoppedChecksIn = (batchId: string) =>
  recordOf(batchId).pipe(
    Effect.map((batch) => {
      const { checks = [] } = batch ?? {};
      return (groupRuns(checks).at(-1) ?? []).filter(({ result }) => result === "stopped");
    }),
  );

export const end = Effect.fn("MergeBatchHistory.end")(function* (
  batchId: string,
  problem: MergeBatchRecord["problem"],
) {
  const endedAt = yield* Clock.currentTimeMillis;
  const ended = (batch: MergeBatchRecord): MergeBatchRecord => ({
    ...batch,
    endedAt,
    sessions: batch.sessions.map((session) =>
      session.outcome ? session : { ...session, outcome: "left" },
    ),
    ...(problem
      ? {
          problem: {
            ...problem,
            detail: problem.detail.slice(0, DETAIL_LIMIT),
            ...(problem.failure ? { failure: problem.failure.slice(0, DETAIL_LIMIT) } : null),
            ...(problem.output ? { output: problem.output.slice(0, DETAIL_LIMIT) } : null),
          },
        }
      : null),
  });
  yield* update((document) => ({
    ...document,
    batches: document.batches.map((batch) => (batch.id === batchId ? ended(batch) : batch)),
    running: document.running.filter((batch) => batch.batchId !== batchId),
  }));
});

const changeRun = (batchId: string, runId: string, next: (run: MergeCheckRun) => MergeCheckRun) =>
  change(batchId, (batch) => ({
    ...batch,
    checks: batch.checks.map((run) => (run.id === runId ? next(run) : run)),
  }));

/** The middle of the last runs that checked a whole batch with this command and passed. */
function estimateOf(
  batches: ReadonlyArray<MergeBatchRecord>,
  projectPath: string,
  command: string,
): MergeCheckRun["estimate"] {
  const durations = batches
    .flatMap((batch) => batch.checks.toReversed())
    .flatMap((run) =>
      run.projectPath === projectPath &&
      run.command === command &&
      run.of === "batch" &&
      !run.retry &&
      run.result === "passed" &&
      run.endedAt !== undefined
        ? [run.endedAt - run.startedAt]
        : [],
    )
    .slice(0, ESTIMATE_RUNS)
    .sort((a, b) => a - b);
  const duration = durations[Math.floor(durations.length / 2)];
  return duration === undefined ? undefined : { duration, runs: durations.length };
}

/** Returns the ID of the new run. */
export const beginCheck = Effect.fn("MergeBatchHistory.beginCheck")(function* (
  batchId: string,
  check: Omit<MergeCheckRun, "id" | "startedAt">,
) {
  const { state } = yield* MergeQueueStorage;
  const estimate = check.retry
    ? undefined
    : estimateOf((yield* SubscriptionRef.get(state)).batches, check.projectPath, check.command);
  const run: MergeCheckRun = {
    id: crypto.randomUUID(),
    ...check,
    startedAt: yield* Clock.currentTimeMillis,
    ...(estimate ? { estimate } : null),
  };
  yield* change(batchId, (batch) => ({
    ...batch,
    checks: [...batch.checks, run].slice(-MERGE_BATCH_CHECK_LIMIT),
  }));
  return run.id;
});

/** Follows one check. `finish` returns the run as the history has it. */
export const followCheck = Effect.fn("MergeBatchHistory.followCheck")(function* (
  batchId: string,
  runId: string,
) {
  const { state } = yield* MergeQueueStorage;
  const services = yield* Effect.context<MergeQueueStorage>();
  return {
    observer: {
      started: Effect.fn("MergeBatchHistory.started")(
        (logs: readonly [string, ...string[]], commands: ReadonlyArray<string> | undefined) =>
          Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis;
            yield* changeRun(batchId, runId, (current) => ({
              ...current,
              startedAt,
              ...(commands
                ? {
                    steps: commands.map((command, index) => ({
                      command,
                      ...(index === 0 ? { startedAt } : null),
                      ...(logs[index] === undefined ? null : { logPath: logs[index] }),
                    })),
                  }
                : { logPath: logs[0] }),
            }));
          }).pipe(Effect.provideContext(services)),
      ),
      stepStarted: (index: number, startedAt: number) =>
        changeRun(batchId, runId, (current) => ({
          ...current,
          ...(current.steps
            ? {
                steps: current.steps.map((step, position) =>
                  position === index ? { ...step, startedAt } : step,
                ),
              }
            : null),
        })).pipe(Effect.provideContext(services)),
      reported: (index: number, report: MergeCheckReport) =>
        changeRun(batchId, runId, (current) =>
          current.steps
            ? {
                ...current,
                steps: current.steps.map((step, position) =>
                  position === index ? { ...step, report } : step,
                ),
              }
            : { ...current, report },
        ).pipe(Effect.provideContext(services)),
    },
    finish: Effect.fn("MergeBatchHistory.finishCheck")(function* (
      result: NonNullable<MergeCheckRun["result"]>,
      {
        endedAt: ended,
        ...found
      }: Pick<MergeCheckRun, "failedTests" | "error" | "slept" | "exitCode"> & {
        /** It can have ended while Cake was closed. */
        readonly endedAt?: number | undefined;
      } = {},
    ) {
      const now = yield* Clock.currentTimeMillis;
      const endedAt = ended === undefined ? now : Math.min(ended + 999, now);
      yield* changeRun(batchId, runId, (current) => ({
        ...current,
        endedAt,
        result,
        ...found,
      }));
      return (yield* SubscriptionRef.get(state)).batches
        .find((batch) => batch.id === batchId)
        ?.checks.find((item) => item.id === runId);
    }),
  };
});
