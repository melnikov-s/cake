import { DateTime, Effect, SubscriptionRef } from "effect";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import type {
  ManagedMergeQueue,
  MergeQueueControl,
  RequestCorrectionInput,
  ReviewedSession,
  StartMergeBatchInput,
} from "../../contracts/worktrees/merge-manager";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  WorktreeLandingCoordinator,
  type ManagerSelection,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import { whileSwitchHeld } from "./autoMergeReadiness";
import { operationIdOf, receiptIn } from "./autoMergeSettlement";
import {
  cameBackUnchanged,
  giveBack,
  isQueued,
  repositoryOf,
  standingOf,
  updateBatch,
  type Member,
} from "./mergeQueue";
import { mergeCheckOf } from "./mergeQueuePolicy";

/**
 * Lets one session that the user chose decide what a project's merge queue merges and when. It
 * only chooses: `mergeQueue` still combines, checks, blames and merges, by the same rules.
 */

/** The calling session, as Cake knows it. Never taken from the call. */
export interface MergeManagerCaller {
  readonly sessionId: string;
  readonly projectPath: string;
}

const refuse = (message: string) =>
  new WorktreeLandingError({ operation: "mergeManager", message });
const asRefusal = Effect.mapError((error: { readonly message: string }) => refuse(error.message));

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
  const location = yield* findLocation({ sessionId }).pipe(asRefusal);
  const configuration = yield* ProjectSessionConfiguration;
  const namespace = yield* resolutionNamespace(sessionId, {
    cwd: location.workingDirectory,
    activeRoot: configuration.sessionDirectory,
    resolvedRoot: configuration.resolvedSessionDirectory,
  }).pipe(asRefusal);
  if (location.projectPath !== projectPath || namespace !== "active")
    return yield* refuse("The merge manager has to be an open session of this project.");
  yield* saveManager(projectPath, sessionId).pipe(asRefusal);
});

/** Asked on every call, so taking the role away works at once. */
const managedProject = Effect.fn("MergeManager.managedProject")(function* (
  caller: MergeManagerCaller,
) {
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find((item) => item.path === caller.projectPath);
  if (!project || project.mergeManagerSessionId !== caller.sessionId)
    return yield* refuse(
      "This session is not the project's merge manager. Only the user can choose one: Project settings, Merge queue, Merge manager. Agents cannot change it.",
    );
  return project;
});

/** The manager's own work, or that of its family, needs someone else's decision. */
const isOwnWork = Effect.fn("MergeManager.isOwnWork")(function* (
  caller: MergeManagerCaller,
  sessionId: string,
) {
  if (sessionId === caller.sessionId) return true;
  const storage = yield* SessionFamilyStorage;
  const family = yield* storage.familyForMember(caller.sessionId);
  return (
    family !== undefined &&
    (yield* storage.familyForMember(sessionId))?.familyId === family.familyId
  );
});

/** The queued work that the manager reviewed, or why the queue cannot act on it any more. */
const reviewedMember = Effect.fn("MergeManager.reviewedMember")(function* (
  caller: MergeManagerCaller,
  { sessionId, commit }: ReviewedSession,
) {
  if (yield* isOwnWork(caller, sessionId))
    return { problem: "a merge manager cannot decide about its own work or its family's" };
  const request = ((yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? []).findLast(
    (item) => item.sessionId === sessionId && item.projectPath === caller.projectPath,
  );
  if (!request) return { problem: "it has not declared readiness in this project" };
  const record = (yield* (yield* ManagedWorktrees).records()).find(
    (item) => item.worktreePath === request.workspacePath,
  );
  if (request.outcome?.merged || receiptIn(record, request))
    return { problem: "it is already merged" };
  if (!isQueued(request))
    return { problem: `it is not in the queue${request.message ? `: ${request.message}` : ""}` };
  if (!request.commit.startsWith(commit.toLowerCase()))
    return { problem: `it now declares ${request.commit}, not the ${commit} you reviewed` };
  const standing = yield* standingOf(request);
  return standing.status === "eligible"
    ? { member: standing.member }
    : { problem: standing.reason };
});

/** Starts exactly what was reviewed, or nothing. */
export const startBatch = Effect.fn("MergeManager.startBatch")(function* (
  caller: MergeManagerCaller,
  { sessions }: StartMergeBatchInput,
) {
  yield* managedProject(caller);
  const members: Member[] = [];
  const problems: string[] = [];
  for (const reviewed of sessions) {
    const { member, problem } = yield* reviewedMember(caller, reviewed);
    if (member) members.push(member);
    else problems.push(`${reviewed.sessionId}: ${problem}`);
  }
  if (problems.length)
    return yield* refuse(
      `Nothing started. Inspect the queue again, then choose again.\n${problems.join("\n")}`,
    );
  const repository = yield* repositoryOf(caller.projectPath);
  const selected: ManagerSelection = {
    by: "manager",
    batchId: crypto.randomUUID(),
    projectPath: caller.projectPath,
    managerSessionId: caller.sessionId,
    requestIds: new Set(members.map(({ request }) => operationIdOf(request))),
  };
  // One step, so that of two calls at the same time only one starts a batch.
  const blocker = yield* SubscriptionRef.modify(
    (yield* WorktreeLandingCoordinator).state,
    (state) => {
      const batch = state.mergeBatches?.get(repository) ?? {};
      const reason = batch.running
        ? "a batch is running in this repository"
        : batch.selected
          ? `batch ${batch.selected.batchId} is about to start`
          : batch.startNow
            ? "the user started a batch"
            : batch.unfinished?.problem.detail;
      return reason
        ? [reason, state]
        : [
            undefined,
            {
              ...state,
              mergeBatches: new Map(state.mergeBatches).set(repository, { ...batch, selected }),
            },
          ];
    },
  );
  if (blocker) return yield* refuse(`Nothing started: ${blocker}.`);
  yield* Effect.logInfo("Merge manager chose a batch", {
    batchId: selected.batchId,
    projectPath: caller.projectPath,
    managerSessionId: caller.sessionId,
    sessions: members.map(({ request }) => ({
      sessionId: request.sessionId,
      commit: request.commit,
    })),
  });
  return { batchId: selected.batchId };
});

/** Takes work out of the queue, also out of a running batch, and has its own session correct it. */
export const requestCorrection = Effect.fn("MergeManager.requestCorrection")(function* (
  caller: MergeManagerCaller,
  { instructions, ...reviewed }: RequestCorrectionInput,
) {
  const repository = yield* repositoryOf(caller.projectPath);
  // Work that is just being merged is merged first, and then there is nothing to correct.
  yield* whileSwitchHeld(
    [caller.projectPath],
    Effect.gen(function* () {
      yield* managedProject(caller);
      const { member, problem } = yield* reviewedMember(caller, reviewed);
      if (!member) return yield* refuse(`Nothing was sent to ${reviewed.sessionId}: ${problem}.`);
      if (yield* cameBackUnchanged(member.request))
        return yield* refuse(
          "The session already got this commit back and declared it again without a change. Read its answer, then start it in a batch, or tell the user why it should not merge.",
        );
      const operationId = operationIdOf(member.request);
      const finding = (yield* SubscriptionRef.get(
        (yield* WorktreeLandingCoordinator).state,
      )).mergeBatches
        ?.get(repository)
        ?.findings?.get(operationId);
      const sent = yield* giveBack(
        member,
        "The project's merge manager asks for a correction.",
        [
          `Session ${caller.sessionId}, which the user chose as merge manager, writes:\n\n${instructions}`,
          ...(finding ? [`Cake's own finding: ${finding.problem}\n\n${finding.evidence}`] : []),
        ].join("\n\n"),
      );
      if (!sent)
        return yield* refuse(
          `Nothing was sent to ${reviewed.sessionId}: it left the queue just now. Inspect the queue again.`,
        );
      yield* updateBatch(repository, (state) => ({
        ...state,
        findings: new Map([...(state.findings ?? [])].filter(([id]) => id !== operationId)),
      }));
    }),
  );
});

/** Everything a manager needs to decide, except the changes themselves, which are in Git. */
export const inspect = Effect.fn("MergeManager.inspect")(function* (caller: MergeManagerCaller) {
  const project = yield* managedProject(caller);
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
          ? "returned"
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
      ...(finding ? { finding } : null),
    });
  }
  const problem = batch?.unfinished?.problem ?? batch?.running?.blocked ?? batch?.stopped?.problem;
  const lastBatch = batch?.results?.get(project.path);
  const queue: ManagedMergeQueue = {
    projectPath: project.path,
    autoMerge: project.autoMergeEnabled === true,
    checkCommand: mergeCheckOf(project)?.script ?? "",
    sessions,
    ...(batch?.running ? { activity: batch.running.activity } : null),
    ...(problem ? { problem } : null),
    ...(lastBatch ? { lastBatch } : null),
  };
  return queue;
});

type ManagerServices = Effect.Services<
  ReturnType<typeof inspect | typeof startBatch | typeof requestCorrection>
>;

/** The operations of one session, whose identity comes from its runtime. */
export const makeMergeQueueControl = (
  caller: MergeManagerCaller,
  run: <A, E>(effect: Effect.Effect<A, E, ManagerServices>) => Promise<A>,
): MergeQueueControl => ({
  inspect: () => run(inspect(caller)),
  startBatch: (input) => run(startBatch(caller, input)),
  requestCorrection: (input) => run(requestCorrection(caller, input)),
});
