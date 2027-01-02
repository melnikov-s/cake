import { Clock, Effect, Option, Struct, SubscriptionRef } from "effect";
import { workTitle } from "../../contracts/session-families/session-family-document";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import { isOpenWorktree } from "../../contracts/worktrees/managed-worktree-data";
import type { MergeQueueProblem } from "../../contracts/worktrees/merge-queue-history";
import type { MergeAgentRun, MergeQueueWorker } from "../../contracts/worktrees/merge-queue-work";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { ApplicationState } from "../../services/storage/ApplicationState";
import {
  MergeQueueStorage,
  type MergeQueueDocument,
  type PausedMergeBatch,
} from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees, type CommandResult } from "../../services/worktrees/ManagedWorktrees";
import type { TargetFailure, TargetRun } from "../../services/worktrees/WorktreeLandingCoordinator";
import { operationIdOf } from "./autoMergeSettlement";
import { stepsOf, type FailedCheck, type FailedChecks } from "./mergeBatchChecks";
import { batchOf, updateBatch } from "./mergeBatchState";
import { batchRulesOf, batchStartOf, fastTrackProblem } from "./mergeQueuePolicy";
import { recentMergesText, type RecentMerge } from "./mergesOutsideQueue";
import { workingDirectories } from "./workingDirectoryWork";

/**
 * A batch whose check also fails on the target branch without it. The batch cannot repair that, so
 * it pauses until the target has a repair, and then goes on by itself.
 */

/** Without positions, because the batch can move the same error to another line. */
const comparable = (error: string) => error.replace(/[:(]\d+(?:[:,]\s?\d+)?\)?/g, "").trim();

/** What this failure of the batch and the run on the target have in common, if it is the same. */
const sharedFailure = (
  failure: FailedCheck,
  step: string | undefined,
  command: string,
  run: Extract<CommandResult, { passed: false }>,
): Pick<TargetFailure, "failedTests" | "error"> | undefined => {
  const known = failure.failedTests?.names;
  if (known?.length) {
    const names = run.failedTests?.names.filter((name) => known.includes(name)) ?? [];
    return names.length ? { failedTests: { names }, error: run.error } : undefined;
  }
  // Another command can fail for a reason of its own, so without names the errors have to match.
  if (failure.error !== undefined)
    return run.error !== undefined && comparable(run.error) === comparable(failure.error)
      ? { error: run.error }
      : undefined;
  return step?.trim() === command.trim() && run.error === undefined && !run.failedTests
    ? {}
    : undefined;
};

/** What a command runs again of the failed check. A file of a failed test in it is enough. */
export function repeatedFailure(
  checks: FailedChecks,
  script: string,
  command: string,
): MergeAgentRun["repeats"] {
  for (const { reason, step, failedTests } of checks) {
    if (reason !== "exit") continue;
    const names = failedTests?.names ?? [];
    const isStep = step !== undefined && stepsOf(script)[step]?.trim() === command.trim();
    if (names.some((name) => command.includes(/[\w./@-]+\.\w+/.exec(name)?.[0] ?? name)))
      return "failed-tests";
    if (isStep) return names.length ? "failed-tests" : "failed-step";
  }
  return undefined;
}

/**
 * Whether the target alone fails the same way as the batch. Only what Cake can compare counts,
 * because a failure of the batch that passes for one of the target would wait for a repair that
 * nobody can make.
 */
export function compareWithTarget(
  batch: { readonly checks: FailedChecks; readonly script: string; readonly target: string },
  {
    branch,
    target,
    command,
    result,
  }: Pick<TargetFailure, "branch" | "target" | "command"> & { readonly result: CommandResult },
): TargetRun {
  if (result.passed) return { refusal: `The command passed on ${branch} alone.` };
  if (result.reason !== "exit")
    return { refusal: `The command gave no result there (${result.reason}).` };
  if (target !== batch.target)
    return {
      refusal: `It ran on ${branch} at ${target}, but the check of the batch failed on top of ${batch.target}.`,
    };
  for (const failure of batch.checks) {
    if (failure.reason !== "exit") continue;
    const step = failure.step === undefined ? undefined : stepsOf(batch.script)[failure.step];
    const shared = sharedFailure(failure, step, command, result);
    if (shared) return { failure: { branch, target, command, ...shared } };
  }
  return {
    refusal: `It failed in another way: no failed test and no error of it is one of the failed check of the batch. Run exactly what failed there.`,
  };
}

/** What the agent reads below the result of its run. Undefined if there is nothing to add. */
export const targetRunText = (id: string, run: TargetRun) =>
  "failure" in run
    ? `Cake compared this with the failed check: ${run.failure.branch} alone fails the same way${run.failure.failedTests ? ` (${run.failure.failedTests.names.slice(0, 5).join(", ")})` : ""}. Do not repair it in this batch. Call worktrees.stopMergeBatch {"targetRun": "${id}", "reason": "…"} with the cause and the commit or session that you suspect. The batch then pauses, Project Chat gets it repaired on ${run.failure.branch}, and the batch goes on by itself.`
    : undefined;

/** One pause for a branch: a newer one replaces it. */
export const pause = Effect.fn("MergeQueue.pause")(function* (paused: PausedMergeBatch) {
  yield* (yield* MergeQueueStorage)
    .update((document) => ({
      ...document,
      paused: [
        paused,
        ...document.paused.filter(
          (item) =>
            item.repository !== paused.repository || item.targetBranch !== paused.targetBranch,
        ),
      ],
    }))
    .pipe(Effect.ignore({ log: "Warn" }));
  yield* Effect.logInfo("Merge batch paused", Struct.omit(paused, ["problem"]));
});

const repairs = (paused: PausedMergeBatch, repository: string, worker: MergeQueueWorker) =>
  paused.repository === repository &&
  worker.role === "repair-target" &&
  worker.checkId === paused.problem.checkId;

/** The batch starts, or nothing is left of it. */
export const endPauses = Effect.fn("MergeQueue.endPauses")(function* (
  repository: string,
  branches: ReadonlySet<string>,
) {
  const storage = yield* MergeQueueStorage;
  const ends = ({ repository: of, targetBranch }: PausedMergeBatch) =>
    of === repository && branches.has(targetBranch);
  if (!(yield* SubscriptionRef.get(storage.state)).paused.some(ends)) return;
  yield* storage
    .update((document) => ({
      ...document,
      paused: document.paused.filter((item) => !ends(item)),
    }))
    .pipe(Effect.ignore({ log: "Warn" }));
});

/** What the queue shows and tells of a pause, with what became of the sessions that had it. */
export const pausedProblem = ({ problem, ended }: PausedMergeBatch): MergeQueueProblem => ({
  ...problem,
  detail: [problem.detail, ...ended.map(({ title, reason }) => `“${title}”: ${reason}`)].join(
    "\n\n",
  ),
});

/** How long a session may do nothing before its repair counts as given up. Its turns can follow
 * one another with a gap, and its readiness is taken only after its turn. */
const QUIET_MS = 60_000;

interface PauseReview {
  readonly paused: PausedMergeBatch;
  /** The queued work that waits for the repair. */
  readonly requests: ReadonlySet<AutoMergeRequest>;
  /** A session is at it, or Cake is about to go on, so nobody has to be told. */
  readonly underway: boolean;
}

type RepairStanding =
  | { readonly status: "active" | "queued" }
  | { readonly status: "idle"; readonly closed: boolean };

const standingsOf = Effect.fn("MergeQueue.repairStandings")(function* <E, R>(
  workers: ReadonlyArray<MergeQueueWorker>,
  mayMerge: (request: AutoMergeRequest) => Effect.Effect<boolean, E, R>,
) {
  const { autoMergeRequests = [], spawnedSessions } = yield* (yield* SessionFamilyStorage).state();
  const records = yield* (yield* ManagedWorktrees).records();
  const working = yield* workingDirectories();
  const inputs = yield* (yield* RendererRequestCoordinator).pendingUserInputs();
  return yield* Effect.forEach(
    workers,
    Effect.fnUntraced(function* (worker): Effect.fn.Return<RepairStanding, E, R> {
      const { sessionId, since } = worker;
      const directory = spawnedSessions.find(
        (item) => item.sessionId === sessionId,
      )?.workingDirectory;
      const record = records.find((item) => item.worktreePath === directory);
      const request = autoMergeRequests.findLast((item) => item.sessionId === sessionId);
      const queued = request?.queuedAt !== undefined && request.state === "ready";
      if (request?.readyToMerge && queued && (request.queuedAt ?? 0) >= since)
        // What somebody holds waits on purpose, and goes on once that ends.
        return { status: (yield* mayMerge(request)) ? "queued" : "active" };
      if (
        request?.state === "landing" ||
        (request?.readyToMerge && !queued && ["pending", "ready"].includes(request.state)) ||
        (directory !== undefined && working.has(directory)) ||
        inputs.some((input) => input.sessionId === sessionId)
      )
        return { status: "active" };
      return { status: "idle", closed: record !== undefined && !isOpenWorktree(record) };
    }),
  );
});

/**
 * Looks at every pause of this repository. One goes on once the target has another commit and no
 * named session still works on it, or once the repair itself waits in the queue. A session that
 * ends without a repair is taken off, so that Project Chat hears of it.
 */
export const reviewPauses = Effect.fn("MergeQueue.reviewPauses")(function* <E, R>(
  repository: string,
  queued: ReadonlyArray<AutoMergeRequest>,
  {
    free,
    mayMerge,
  }: {
    /** No batch of the repository runs. */
    readonly free: boolean;
    readonly mayMerge: (request: AutoMergeRequest) => Effect.Effect<boolean, E, R>;
  },
) {
  const storage = yield* MergeQueueStorage;
  const document = yield* SubscriptionRef.get(storage.state);
  const pauses = document.paused.filter((item) => item.repository === repository);
  if (!pauses.length) return [];
  const worktrees = yield* ManagedWorktrees;
  const records = yield* worktrees.records();
  const { projects } = (yield* ApplicationState).snapshot();
  const families = yield* (yield* SessionFamilyStorage).state();
  const now = yield* Clock.currentTimeMillis;
  const known = (yield* batchOf(repository))?.idleRepairs;
  const idle = new Map<string, number>();
  const reviews: PauseReview[] = [];
  for (const paused of pauses) {
    const { batchId, targetBranch } = paused;
    const waiting = queued.filter(
      ({ workspacePath }) =>
        records.find((item) => item.worktreePath === workspacePath)?.baseBranch === targetBranch,
    );
    const [first] = waiting;
    const project = projects.find((item) => item.path === paused.projectPath);
    // The merge manager that the user has chosen since decides what is checked next.
    if (!first || !project || project.mergeManagerSessionId !== undefined) {
      yield* endPauses(repository, new Set([targetBranch]));
      continue;
    }
    const manual = waiting.some((item) => batchRulesOf(project, item).batchStart === "manual");
    const workers = document.repairs.filter((worker) => repairs(paused, repository, worker));
    const standings = yield* standingsOf(workers, mayMerge);
    const active = standings.some(({ status }) => status === "active");
    const target = yield* worktrees.batchTarget(first.workspacePath).pipe(Effect.option);
    const moved = Option.isSome(target) && target.value.commit !== paused.target;
    if (!active && (moved || (!manual && standings.some(({ status }) => status === "queued")))) {
      if (!free) {
        reviews.push({ paused, requests: new Set(waiting), underway: true });
        continue;
      }
      yield* goOn(paused, waiting, manual);
      continue;
    }
    const over: Array<{ worker: MergeQueueWorker; reason: string }> = [];
    for (const [index, worker] of workers.entries()) {
      const standing = standings[index];
      if (standing?.status === "queued") {
        over.push({
          worker,
          reason:
            "Its repair waits in the merge queue, and no batch takes the paused work by itself.",
        });
        continue;
      }
      if (standing?.status !== "idle") continue;
      const key = `${worker.sessionId}:${worker.since}`;
      const since = known?.get(key) ?? now;
      if (standing.closed || now - since >= QUIET_MS)
        over.push({
          worker,
          reason: `It ${standing.closed ? "was closed" : "ended"} without a repair on ${targetBranch}.`,
        });
      else idle.set(key, since);
    }
    if (over.length) {
      const ended = [
        ...paused.ended,
        ...over.map(({ worker: { sessionId }, reason }) => ({
          sessionId,
          reason,
          title: workTitle(families, sessionId) ?? "Session",
        })),
      ];
      const gone = new Set(over.map(({ worker }) => worker));
      yield* storage
        .update((current) => ({
          ...current,
          repairs: current.repairs.filter((worker) => !gone.has(worker)),
          paused: current.paused.map((item) =>
            item.batchId === batchId ? { ...item, ended } : item,
          ),
        }))
        .pipe(Effect.ignore({ log: "Warn" }));
      yield* Effect.logInfo("Repair of a paused merge batch ended", {
        batchId,
        sessionIds: over.map(({ worker }) => worker.sessionId),
      });
      reviews.push({
        paused: { ...paused, ended },
        requests: new Set(waiting),
        underway: over.length < workers.length,
      });
      continue;
    }
    reviews.push({ paused, requests: new Set(waiting), underway: workers.length > 0 });
  }
  if (JSON.stringify([...(known ?? [])]) !== JSON.stringify([...idle]))
    yield* updateBatch(repository, (state) => ({ ...state, idleRepairs: idle }));
  return reviews;
});

/** Starts the check again on the new target, with the authority that the batch had. */
const goOn = Effect.fn("MergeQueue.goOn")(function* (
  paused: PausedMergeBatch,
  waiting: ReadonlyArray<AutoMergeRequest>,
  manual: boolean,
) {
  const { repository, targetBranch, startedBy } = paused;
  const requestIds = new Set(
    waiting.map(operationIdOf).filter((id) => paused.requestIds.includes(id)),
  );
  if (requestIds.size)
    yield* updateBatch(repository, (state) => {
      if (!manual)
        return { ...state, restarted: new Set([...(state.restarted ?? []), ...requestIds]) };
      // Somebody started these, and only these. Everything else still waits for a start.
      return startedBy !== "timer" && !state.selected && !state.startNow
        ? { ...state, selected: { by: startedBy, batchId: crypto.randomUUID(), requestIds } }
        : state;
    });
  const over = (document: MergeQueueDocument) =>
    document.repairs.filter((worker) => !repairs(paused, repository, worker));
  yield* (yield* MergeQueueStorage)
    .update((document) => ({ ...document, repairs: over(document) }))
    .pipe(Effect.ignore({ log: "Warn" }));
  yield* endPauses(repository, new Set([targetBranch]));
  yield* Effect.logInfo("Paused merge batch goes on", {
    batchId: paused.batchId,
    target: paused.target,
    requestIds: [...requestIds],
  });
});

/** What Project Chat has to do. It alone reads this. */
export const pauseInstructions = (
  { targetBranch, ended, projectPath }: PausedMergeBatch,
  recent: ReadonlyArray<RecentMerge>,
  projects: ReadonlyArray<Parameters<typeof fastTrackProblem>[0] & {}>,
) => {
  const project = projects.find((item) => item.path === projectPath);
  const manual = !project?.autoMergeEnabled || batchStartOf(project) === "manual";
  return [
    ended.length
      ? `The batch is still paused, because ${ended.at(-1)?.title ?? "the session"} left no repair on ${targetBranch}. Read what it found with sessions.read, then continue it or start another session.`
      : undefined,
    recent.length
      ? `This merged into ${targetBranch} without the full check since the last one passed, newest first. Look there first:\n${recentMergesText(recent)}`
      : `Cake knows of nothing that merged into ${targetBranch} without the full check since the last one passed, so look at the commits on ${targetBranch}.`,
    `If one of these sessions caused it, send it back there with sessions.send; if it is resolved, first restore it with sessions.resolve {targets: [{kind: "project", sessionId}], resolved: false}. Otherwise start a session with sessions.create. Tell it the failed test and the error, and to check only its own change.`,
    fastTrackProblem(project) === undefined
      ? "Put the repair on the fast track: sessions.set-fast-track {sessionId, enabled: true}, or fastTrack: true on sessions.create. You need no request of the user for this."
      : manual
        ? `The fast track is not available here, because nothing merges by itself in this project (Auto-merge is off or mergeBatchStart is manual). Once the repair is ready, tell the user. When the user asks for it, merge the repair alone with worktrees.mergeNow, and the paused batch goes on.`
        : undefined,
    `Name the session with worktrees.assignQueueRepair {sessionId}, so that the user sees who repairs it and Cake tells you if it ends without a repair.`,
    `Once the repair is on ${targetBranch}, the batch goes on by itself. Do not restart it. Only if the failure was a fluke, call worktrees.restartMergeQueue {}${manual ? ", when the user asks for it" : ""}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
};
