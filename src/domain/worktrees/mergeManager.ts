import { Clock, DateTime, Effect, Struct, SubscriptionRef } from "effect";
import { onFastTrack, workTitle } from "../../contracts/session-families/session-family-document";
import type { AutoMergeRequest, MergeQueue } from "../../contracts/worktrees/auto-merge";
import type {
  InspectMergeQueueInput,
  ManagedMergeQueue,
  MergeQueueControl,
} from "../../contracts/worktrees/merge-manager";
import { groupRuns, type MergeBatchRecord } from "../../contracts/worktrees/merge-queue-history";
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
import { pausedProblem } from "./mergeQueuePause";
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
const INSPECTED_MERGES = 20;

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

const SHOWN_REASON = 300;
const short = (text: string) =>
  text.length > SHOWN_REASON ? `${text.slice(0, SHOWN_REASON)}…` : text;
/** What came of a batch. Its ID leads to the rest. */
const inShort = (batch: MergeBatchRecord): MergeBatchRecord => ({
  ...Struct.pick(batch, [
    "id",
    "repository",
    "projectPaths",
    "targetBranch",
    "startedBy",
    "startedAt",
    "endedAt",
  ]),
  ...(batch.problem
    ? {
        problem: {
          ...Struct.omit(batch.problem, ["output"]),
          detail: short(batch.problem.detail),
          ...(batch.problem.failure ? { failure: short(batch.problem.failure) } : null),
        },
      }
    : null),
  sessions: batch.sessions.map((item) =>
    Struct.pick(item, ["sessionId", "projectPath", "title", "commit", "outcome"]),
  ),
  checks: [],
});
/** What ran last on the commit that would merge, and the check that stopped the batch. */
const lastChecksOf = ({ checks, combined, problem }: MergeBatchRecord) => {
  const rounds = groupRuns(checks);
  const current = rounds.filter((runs) =>
    runs.some((run) => run.commit === combined?.commit || run.id === problem?.checkId),
  );
  return (current.length ? current : rounds.slice(-1)).flat();
};

/**
 * Everything somebody needs to decide, except the changes themselves, which are in Git. Older
 * batches and the details of one are only shown on request, because they outgrow a tool result.
 */
export const inspect = Effect.fn("MergeManager.inspect")(function* (
  caller: MergeManagerCaller,
  { batchId, history: wantsHistory }: InspectMergeQueueInput = {},
) {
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
  const stored = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  const recorded = stored.batches.filter((item) => item.repository === repository);
  if (batchId !== undefined && wantsHistory)
    return yield* refuse("Pass either batchId or history.");
  const named = recorded.filter((item) => item.id === batchId);
  if (batchId !== undefined && !named.length)
    return yield* refuse("This queue has no batch with that ID. history: true lists the latest.");
  const runs = recorded.filter((item) => item.endedAt === undefined);
  const batches =
    batchId !== undefined
      ? named
      : wantsHistory
        ? recorded.slice(0, INSPECTED_BATCHES).map((item) => inShort(item))
        : (runs.length ? runs : recorded.slice(0, 1)).map((item) => ({
            ...item,
            checks: lastChecksOf(item),
            sessions: item.sessions.map((session) =>
              session.reason ? { ...session, reason: short(session.reason) } : session,
            ),
          }));
  const isAboutBatches = batchId !== undefined || wantsHistory === true;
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
    const hold = stored.holds.find((item) => item.sessionId === request.sessionId);
    const standing = isQueued(request) ? yield* standingOf(request) : undefined;
    const status = batch?.running?.requestIds.has(operationId)
      ? "in-batch"
      : standing
        ? standing.status === "eligible"
          ? "waiting"
          : "held"
        : request.state === "landing"
          ? request.queuedAt === undefined
            ? "merging-on-fast-track"
            : "returned"
          : request.state === "failed"
            ? "failed"
            : "unsettled";
    const reason = standing
      ? standing.status === "eligible"
        ? undefined
        : standing.reason
      : request.message;
    const adding = batch?.running?.adding?.has(operationId)
      ? "Added to the running batch, which takes it before it checks or merges again."
      : undefined;
    const notAdded = batch?.running?.notAdded?.get(operationId);
    sessions.push({
      sessionId: request.sessionId,
      title: workTitle(document, request.sessionId) ?? request.sessionId,
      status,
      ...((reason ?? adding ?? notAdded)
        ? { reason: reason ?? adding ?? `Not added to the running batch: ${notAdded}` }
        : null),
      ...(hold ? { heldBy: hold.by } : null),
      commit: request.commit,
      worktreePath: request.workspacePath,
      baseBranch: record.baseBranch,
      ...(request.queuedAt === undefined
        ? null
        : { queuedAt: DateTime.formatIso(DateTime.makeUnsafe(request.queuedAt)) }),
      validationClaimed: request.needsQueueCheck !== true,
      ...(onFastTrack(document, request.sessionId) ? { fastTrack: true as const } : null),
      ...(finding ? { finding } : null),
    });
  }
  const problem = batch?.unfinished?.problem ?? batch?.running?.blocked ?? batch?.stopped?.problem;
  const pause = stored.paused.find((item) => item.repository === repository);
  const lastBatch = batch?.results?.get(project.path);
  const work = state.mergeQueueWork?.find((item) => item.projectPath === project.path);
  const shown = state.mergeQueues?.find((item) => item.projectPaths.includes(project.path));
  const nextBatch =
    shown && batchStartOf(project) === "automatic" && project.mergeManagerSessionId === undefined
      ? nextBatchOf(shown, yield* Clock.currentTimeMillis)
      : undefined;
  const queue: ManagedMergeQueue = {
    projectPath: project.path,
    autoMergeEnabled: project.autoMergeEnabled === true,
    batchStart: batchStartOf(project),
    checkCommand: mergeCheckOf(project)?.script ?? "",
    sessions: isAboutBatches ? [] : sessions,
    ...(nextBatch ? { nextBatch } : null),
    ...(batch?.running ? { activity: batch.running.activity } : null),
    ...(problem ? { problem } : null),
    ...(pause ? { paused: pausedProblem(pause) } : null),
    fastTracked: stored.outside
      .filter((item) => item.repository === repository && item.how === "fast-track")
      .slice(0, INSPECTED_MERGES)
      .map(({ sessionId, title, targetBranch, commit, mergedAt }) => ({
        sessionId,
        title,
        targetBranch,
        ...(commit === undefined ? null : { commit }),
        mergedAt: DateTime.formatIso(DateTime.makeUnsafe(mergedAt)),
      })),
    ...(lastBatch ? { lastBatch } : null),
    decides: readOnly === undefined,
    ...(batch?.stopped && !batch.running ? { stopped: batch.stopped.by ?? "problem" } : null),
    ...(work ? { work } : null),
    batches,
  };
  return queue;
});

type ManagerServices = Effect.Services<
  ReturnType<
    | typeof inspect
    | typeof decisions.runCommand
    | typeof decisions.startBatch
    | typeof decisions.addToBatch
    | typeof decisions.returnWork
    | typeof decisions.stopBatch
    | typeof decisions.rejectWork
    | typeof decisions.holdWork
    | typeof decisions.setBatchStart
    | typeof decisions.assignRepair
    | typeof decisions.mergeNow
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
    inspect: (input) => run(inspect(caller, input)),
    runCommand: (input) => decide((decider) => decisions.runCommand(decider, input)),
    startBatch: (input) => decide((decider) => decisions.startBatch(decider, input)),
    addToBatch: (input) => decide((decider) => decisions.addToBatch(decider, input)),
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
    mergeNow: (input) => decide((decider) => decisions.mergeNow(decider, input)),
  };
};
