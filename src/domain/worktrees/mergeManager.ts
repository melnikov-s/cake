import { Clock, DateTime, Effect, SubscriptionRef } from "effect";
import { mergesDirectly } from "../../contracts/session-families/session-family-document";
import type { AutoMergeRequest, MergeQueue } from "../../contracts/worktrees/auto-merge";
import type { ManagedMergeQueue, MergeQueueControl } from "../../contracts/worktrees/merge-manager";
import { workingSessionsLabel } from "../../utils/next-merge-batch";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { whileSwitchHeld } from "./autoMergeReadiness";
import { operationIdOf, receiptIn } from "./autoMergeSettlement";
import { batchOfAgent } from "./mergeBatchHistory";
import { managerProblem } from "./mergeManagerStatus";
import { isQueued, standingOf } from "./mergeQueue";
import { repositoryOf } from "./mergeQueueRepository";
import * as decisions from "./mergeQueueDecisions";
import { asRefusal, authorize, refuse, type MergeQueueDecider } from "./mergeQueueDecisions";
import { batchStartOf, mergeCheckOf } from "./mergeQueuePolicy";

/**
 * Lets one session that the user chose decide what a project's merge queue merges and when. Cake
 * still owns the check, publication and recovery.
 */

/** The calling session, as Cake knows it. Never taken from the call. */
export interface MergeManagerCaller {
  readonly sessionId: string;
  readonly projectPath: string;
}

const INSPECTED_BATCHES = 10;

const saveManager = Effect.fn("MergeManager.save")(function* (
  projectPath: string,
  sessionId: string | undefined,
) {
  const application = yield* ApplicationState;
  // A batch that is just moving the target finishes first, as when Auto-merge goes off.
  yield* whileSwitchHeld(
    [projectPath],
    application.transact((state) =>
      state.projects.some((item) => item.path === projectPath)
        ? Effect.succeed({
            ...state,
            projects: state.projects.map((item) => {
              if (item.path !== projectPath) return item;
              const { mergeManagerSessionId: _previous, ...project } = item;
              return sessionId ? { ...project, mergeManagerSessionId: sessionId } : project;
            }),
          })
        : Effect.fail(refuse("The project is not registered.")),
    ),
  );
  yield* Effect.logInfo("Merge manager changed", { projectPath, managerSessionId: sessionId });
});

/** The user's choice. No agent operation reaches this. */
export const assign = Effect.fn("MergeManager.assign")(function* (
  projectPath: string,
  sessionId: string | null,
) {
  if (sessionId === null) return yield* saveManager(projectPath, undefined).pipe(asRefusal);
  const problem = yield* managerProblem(projectPath, sessionId);
  if (problem)
    return yield* refuse(
      `The merge manager has to be an open session of this project, and ${problem}.`,
    );
  yield* saveManager(projectPath, sessionId).pipe(asRefusal);
});

/**
 * Project Chat decides like a merge manager while the user has chosen none. A session that Cake gave
 * a batch keeps that role after the batch, so that it hears why it has nothing to decide any more.
 */
export const deciderOf = Effect.fn("MergeManager.deciderOf")(function* (
  caller: MergeManagerCaller,
): Effect.fn.Return<MergeQueueDecider, never, ApplicationState | MergeQueueStorage> {
  if (caller.sessionId === projectChatSessionId(caller.projectPath))
    return { ...caller, by: "project-chat" };
  const manages = (yield* ApplicationState)
    .snapshot()
    .projects.some(
      (item) => item.path === caller.projectPath && item.mergeManagerSessionId === caller.sessionId,
    );
  return {
    ...caller,
    by: !manages && (yield* batchOfAgent(caller.sessionId)) ? "batch-agent" : "manager",
  };
});

/** What the next batch waits for, unless something else than its timer or numbers decides. */
const nextBatchOf = (queue: MergeQueue, now: number) => {
  if (queue.startsAt === undefined) return undefined;
  const minutes = Math.ceil((queue.startsAt - now) / 60_000);
  if (minutes > 0 && queue.workingSessions) {
    const trigger = queue.triggerSessions ? ` at ${queue.triggerSessions} ready or` : "";
    const limit = queue.activity
      ? `Eligible${trigger} in ${minutes} min, once the running batch ends`
      : `Starts${trigger} in ${minutes} ${minutes === 1 ? "minute" : "minutes"} at the latest`;
    return `${workingSessionsLabel(queue.workingSessions)}. ${queue.readySessions} ready. ${limit}`;
  }
  return queue.activity ? "Starts after the running batch" : "Starting";
};

/** Everything somebody needs to decide, except the changes themselves, which are in Git. */
export const inspect = Effect.fn("MergeManager.inspect")(function* (caller: MergeManagerCaller) {
  const decider = yield* deciderOf(caller);
  const known = (yield* ApplicationState)
    .snapshot()
    .projects.find((item) => item.path === caller.projectPath);
  // Project Chat can always look. A merge manager only takes its decisions.
  const readOnly =
    decider.by === "project-chat" && known?.mergeManagerSessionId !== undefined ? known : undefined;
  const project = readOnly ?? (yield* authorize(decider));
  const document = yield* (yield* SessionFamilyStorage).state();
  const records = yield* (yield* ManagedWorktrees).records();
  const state = yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state);
  const repository = yield* repositoryOf(project.path);
  const batch = state.mergeBatches?.get(repository);
  const latest = new Map<string, AutoMergeRequest>();
  for (const request of document.autoMergeRequests ?? [])
    if (request.projectPath === project.path) latest.set(request.sessionId, request);
  const sessions: Array<ManagedMergeQueue["sessions"][number]> = [];
  for (const request of latest.values()) {
    const record = records.find((item) => item.worktreePath === request.workspacePath);
    if (
      !record ||
      ["resolved", "discarded", "missing"].includes(record.state ?? "active") ||
      request.state === "landed" ||
      request.state === "canceled" ||
      receiptIn(record, request)
    )
      continue;
    const operationId = operationIdOf(request);
    const finding = batch?.findings?.get(operationId);
    const standing = isQueued(request) ? yield* standingOf(request) : undefined;
    const status = batch?.running?.requestIds.has(operationId)
      ? "in-batch"
      : standing
        ? standing.status === "eligible"
          ? "waiting"
          : "held"
        : request.state === "landing"
          ? request.queuedAt === undefined
            ? "merging-directly"
            : "returned"
          : request.state === "failed"
            ? "failed"
            : "unsettled";
    const reason = standing
      ? standing.status === "eligible"
        ? undefined
        : standing.reason
      : request.message;
    sessions.push({
      sessionId: request.sessionId,
      title:
        document.spawnedSessions.find((item) => item.sessionId === request.sessionId)?.title ??
        request.sessionId,
      status,
      ...(reason ? { reason } : null),
      commit: request.commit,
      worktreePath: request.workspacePath,
      baseBranch: record.baseBranch,
      ...(request.queuedAt === undefined
        ? null
        : { queuedAt: DateTime.formatIso(DateTime.makeUnsafe(request.queuedAt)) }),
      validationClaimed: request.needsQueueCheck !== true,
      ...(mergesDirectly(document, request.sessionId) ? { mergeDirectly: true as const } : null),
      ...(finding ? { finding } : null),
    });
  }
  const problem = batch?.unfinished?.problem ?? batch?.running?.blocked ?? batch?.stopped?.problem;
  const lastBatch = batch?.results?.get(project.path);
  const work = state.mergeQueueWork?.find((item) => item.projectPath === project.path);
  const shown = state.mergeQueues?.find((item) => item.projectPaths.includes(project.path));
  const nextBatch =
    shown && batchStartOf(project) === "automatic" && project.mergeManagerSessionId === undefined
      ? nextBatchOf(shown, yield* Clock.currentTimeMillis)
      : undefined;
  const queue: ManagedMergeQueue = {
    projectPath: project.path,
    batchStart: batchStartOf(project),
    checkCommand: mergeCheckOf(project)?.script ?? "",
    sessions,
    ...(nextBatch ? { nextBatch } : null),
    ...(batch?.running ? { activity: batch.running.activity } : null),
    ...(problem ? { problem } : null),
    ...(lastBatch ? { lastBatch } : null),
    decides: readOnly === undefined,
    mayStart:
      readOnly === undefined &&
      (decider.by === "batch-agent" || batchStartOf(project) === "automatic"),
    ...(batch?.stopped && !batch.running ? { stopped: batch.stopped.by ?? "problem" } : null),
    ...(work ? { work } : null),
    batches: (yield* SubscriptionRef.get((yield* MergeQueueStorage).state)).batches
      .filter((item) => item.repository === repository)
      .slice(0, INSPECTED_BATCHES),
  };
  return queue;
});

type ManagerServices = Effect.Services<
  ReturnType<
    | typeof inspect
    | typeof decisions.runCommand
    | typeof decisions.startBatch
    | typeof decisions.returnWork
    | typeof decisions.stopBatch
    | typeof decisions.rejectWork
    | typeof decisions.holdWork
    | typeof decisions.setBatchStart
    | typeof decisions.assignRepair
  >
>;

/** The operations of one session, whose identity comes from its runtime. */
export const makeMergeQueueControl = (
  caller: MergeManagerCaller,
  run: <A, E>(effect: Effect.Effect<A, E, ManagerServices>) => Promise<A>,
): MergeQueueControl => {
  const decide = <A, E, R extends ManagerServices>(
    act: (decider: MergeQueueDecider) => Effect.Effect<A, E, R>,
  ) => run(Effect.flatMap(deciderOf(caller), act));
  return {
    inspect: () => run(inspect(caller)),
    runCommand: (input) => decide((decider) => decisions.runCommand(decider, input)),
    startBatch: (input) => decide((decider) => decisions.startBatch(decider, input)),
    requestCorrection: ({ instructions, ...reviewed }) =>
      decide((decider) =>
        decisions.returnWork(decider, { sessions: [reviewed], note: instructions }),
      ),
    rejectWork: (input) => decide((decider) => decisions.rejectWork(decider, input)),
    stopBatch: (input) => decide((decider) => decisions.stopBatch(decider, input)),
    hold: (input) => decide((decider) => decisions.holdWork(decider, input)),
    setBatchStart: ({ start }) => decide((decider) => decisions.setBatchStart(decider, start)),
    assignRepair: ({ sessionId, repairTarget }) =>
      decide((decider) => decisions.assignRepair(decider, sessionId, repairTarget)),
  };
};
