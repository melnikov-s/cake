import { Effect, Stream } from "effect";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { CAKE_CHAT_TODO_SCOPE } from "../../contracts/projects/project-todos";
import { prepareRestore } from "../projects/projectTodos";
import { completeLinkedForProject, recordLifecycle } from "../projects/projectTodoResolution";
import {
  ResolutionRejected,
  ResolutionCleanupFailed,
  type ResolutionCleanupFailure,
  type WorkingDirectoryResolutionFailure,
} from "../../contracts/project-sessions/project-session-resolution";
import * as artifacts from "../artifacts/artifacts";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import { childCheckoutsFirst } from "../worktrees/worktreeRetirementOrder";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import * as projectSessionLocations from "./projectSessionLocations";
import { resolutionNamespace } from "./projectSessionResolution";
import * as reviews from "../reviews/reviews";
import * as subagentLifetime from "../subagents/subagentLifetime";
import {
  forgetProjectSessions,
  getState,
  setProjectSessionLabels,
  setSessionUnread,
} from "../application/application";
import { defaultProjectWorkflow } from "../../contracts/application/application-data";
import { withdrawnByResolution } from "../../contracts/worktrees/auto-merge";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import {
  ProjectSessionError,
  type ProjectSessionLocation,
  type ProjectSessionTarget,
} from "../../contracts/project-sessions/project-session-data";
import {
  archiveLocation,
  asError,
  findLocation,
  publishCatalogChange,
  publishCatalogStatus,
} from "./projectSessionMetadata";
import { ArtifactGarbageCollector } from "../../services/artifacts/ArtifactGarbageCollector";
import {
  CakeSessionRuntimes,
  type ResolutionReconciliation,
  type SessionRuntimeError,
} from "../../services/integrations/CakeSessionRuntimes";
import { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { projectSessionTurnReport } from "./projectSessionTurnReport";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  familyMember,
  familyMemberIds,
  type SessionFamily,
} from "../../contracts/session-families/session-family-document";

const error = (operation: string, message: string) =>
  new ProjectSessionError({ operation, message });

const familyMembers = familyMemberIds;

const rejected = (operation: string, sessionIds: readonly string[], message: string) =>
  new ResolutionRejected({ operation, sessionIds, message });

// Lock/storage adapters must not erase a known resolution outcome.
const asLifecycleError = (operation: string) =>
  Effect.mapError((cause: unknown) =>
    cause instanceof ResolutionRejected || cause instanceof ResolutionCleanupFailed
      ? cause
      : error(operation, cause instanceof Error ? cause.message : String(cause)),
  );

const cleanupResolved = Effect.fn("ProjectSessions.cleanupResolved")(function* (
  locations: readonly ProjectSessionLocation[],
  resolvedSessionIds: readonly string[],
  operation: string,
) {
  const byDirectory = new Map(locations.map((location) => [location.workingDirectory, location]));
  const records = yield* (yield* ManagedWorktrees).records();
  const cleanupFailures: ResolutionCleanupFailure[] = [];
  for (const directory of childCheckoutsFirst([...byDirectory.keys()], records)) {
    const location = byDirectory.get(directory);
    if (!location) continue;
    const outcome = yield* managedWorktrees
      .cleanupResolved(directory, location.sessionDirectory)
      .pipe(Effect.result);
    if (outcome._tag === "Failure") {
      const cause = outcome.failure;
      cleanupFailures.push({
        workingDirectory: directory,
        kind: cause.retentionKind ?? "retryable",
        message: cause.message,
      });
    }
  }
  if (cleanupFailures.length)
    return yield* new ResolutionCleanupFailed({
      operation,
      resolvedSessionIds,
      cleanupFailures,
      message: `Sessions resolved, but Cake kept their worktree folders: ${cleanupFailures.map((failure) => `${failure.workingDirectory}: ${failure.message}`).join("; ")} Cake tries again when it next starts, or at once with Delete Resolved Worktrees in the project menu.`,
    });
});

const familyMemberLocation = Effect.fn("ProjectSessions.familyMemberLocation")(function* (
  family: SessionFamily,
  sessionId: string,
  operation: string,
) {
  const member = familyMember(family, sessionId);
  if (!member) return yield* error(operation, `Session ${sessionId} is not in that family`);
  return yield* findLocation({ sessionId, workingDirectory: member.workingDirectory }).pipe(
    asError(operation),
  );
});

const archiveAuthority = Effect.fn("ProjectSessions.archiveAuthority")(function* (
  sessionId: string,
  location: ProjectSessionLocation,
  operation: string,
  {
    publish = true,
    afterCommit,
    resolvedSessionIds = [sessionId],
    peers,
    resolvedBy,
  }: {
    readonly publish?: boolean;
    readonly afterCommit?: Effect.Effect<void, ProjectSessionError>;
    readonly resolvedSessionIds?: readonly string[];
    readonly peers?: readonly string[];
    readonly resolvedBy?: string | undefined;
  } = {},
) {
  const archive = yield* SessionArchiveStorage;
  const namespace = yield* archive
    .locate(sessionId, archiveLocation(location))
    .pipe(asError(operation));
  if (!namespace)
    return yield* rejected(operation, [sessionId], "Activate a Draft before resolving it");
  // Finish the short authority/publication sequence even if the caller leaves.
  // Checkout cleanup remains interruptible and is not part of this commit.
  yield* Effect.gen(function* () {
    if (namespace === "active") {
      yield* (yield* ApplicationState).todoLifecycle
        .transition(projectSessionLocations.archive(sessionId, location, peers))
        .pipe(asError(operation));
      for (const id of resolvedSessionIds)
        yield* Effect.logInfo("Session resolved", {
          sessionId: id,
          parentSessionId: sessionId,
          operation,
        });
      yield* recordActivity({
        kind: "resolution",
        title:
          resolvedSessionIds.length > 1 ? "Session Family resolved" : "Project Session resolved",
        sessionId,
        projectPath: location.projectPath,
      });
    }
    const families = yield* SessionFamilyStorage;
    if ((yield* families.state()).pendingWithdrawals?.some((id) => resolvedSessionIds.includes(id)))
      yield* families
        .fenceResolution(resolvedSessionIds, false, resolvedBy)
        .pipe(asError(operation));
    yield* subagentLifetime.clearWorkerResolutionFence(sessionId);
    // Every entry point (merge-and-resolve, auto-merge, sessions.resolve, Done) commits here, so
    // no review/merge/resolve/next-step decision outlives the work it asked about.
    yield* families.closeResolvedCompletions(resolvedSessionIds).pipe(asError(operation));
    for (const id of resolvedSessionIds)
      yield* setSessionUnread(id, false).pipe(asError(operation));
    if (publish) yield* publishCatalogStatus(sessionId, location, true).pipe(asError(operation));
    if (afterCommit) yield* afterCommit;
    if (namespace === "active")
      yield* recordLifecycle(location.projectPath, sessionId, true).pipe(asError(operation));
    yield* completeLinkedForProject(location.projectPath).pipe(asError(operation));
  }).pipe(Effect.uninterruptible);
});

const restoreAuthority = Effect.fn("ProjectSessions.restoreAuthority")(function* (
  sessionId: string,
  location: ProjectSessionLocation,
  operation: string,
  publish = true,
  peers?: readonly string[],
) {
  const archive = yield* SessionArchiveStorage;
  const namespace = yield* archive
    .locate(sessionId, archiveLocation(location))
    .pipe(asError(operation));
  if (!namespace) return yield* error(operation, "Only a resolved Project Session can be restored");
  const restored =
    namespace === "resolved"
      ? yield* (yield* ApplicationState).todoLifecycle
          .transition(
            Effect.gen(function* () {
              const family = yield* (yield* SessionFamilyStorage).familyForMember(sessionId);
              yield* prepareRestore(
                [location.projectPath, CAKE_CHAT_TODO_SCOPE],
                family ? familyMemberIds(family) : [sessionId],
              );
              return yield* projectSessionLocations.restore(sessionId, location, peers);
            }),
          )
          .pipe(asError(operation))
      : location;
  if (publish) {
    yield* publishCatalogStatus(sessionId, restored, false).pipe(asError(operation));
    yield* publishCatalogChange(sessionId, restored, false).pipe(asError(operation));
  }
  if (namespace === "resolved") {
    yield* Effect.logInfo("Session restored", { sessionId, operation });
    yield* recordLifecycle(location.projectPath, sessionId, false).pipe(asError(operation));
    yield* completeLinkedForProject(location.projectPath).pipe(asError(operation));
  }
  return restored;
});

interface ResolutionOptions {
  /** The agent that resolves it. A person or a merge otherwise. */
  readonly resolvedBy?: string | undefined;
}

type LifecycleTransition =
  | { readonly resolved: true; readonly coordination: SessionCoordination["Service"] }
  | { readonly resolved: false };

const reconcileResolution = (
  storage: SessionFamilyStorage["Service"],
  coordination: SessionCoordination["Service"],
  operation: string,
): ResolutionReconciliation<ProjectSessionError> => {
  const settleReceipt = Effect.fn("ProjectSessions.settleResolutionReceipt")(function* (
    targetSessionId: string,
    input: { readonly turnId: string; readonly text: string },
    outcome: "complete" | "failed" | "aborted",
  ) {
    const envelope = parseCrossSessionMessage(input.text)?.metadata;
    if (envelope)
      yield* coordination
        .settleTurn(input.turnId, outcome, {
          targetSessionId,
          threadId: envelope.threadId,
          messageId: envelope.messageId,
          senderSessionId: envelope.sender.sessionId,
        })
        .pipe(asError(operation));
  });
  return {
    canceled: Effect.fn("ProjectSessions.reconcileCanceledInputs")(
      function* (targetSessionId, inputs) {
        for (const input of inputs) yield* settleReceipt(targetSessionId, input, "aborted");
      },
    ),
    settled: Effect.fn("ProjectSessions.reconcileSavedAnswer")(
      function* (sessionId, input, result) {
        const outcome = result.stopReason === "stop" ? "complete" : "failed";
        const document = yield* storage.state().pipe(asError(operation));
        const owed = [...(document.retainedResolution?.turns ?? []), ...document.turns].find(
          (turn) => turn.turnId === input.turnId && turn.sessionId === sessionId,
        );
        // This is a storage-only recovery, not a live turn callback. The saved answer
        // becomes the result that is owed; do not publish or wake.
        if (owed)
          yield* storage
            .settleTurn(
              input.turnId,
              outcome,
              projectSessionTurnReport(sessionId, owed, outcome, result),
            )
            .pipe(asError(operation));
        yield* settleReceipt(sessionId, input, outcome);
      },
    ),
  };
};

import { catalogHandoffs } from "../../services/storage/sessionHandoffChain";

const transition = Effect.fn("ProjectSessions.transitionLifecycle")(function* (
  target: ProjectSessionTarget,
  mode: LifecycleTransition,
  operation: string,
  options: ResolutionOptions = {},
  publish = true,
  standaloneOnly = false,
) {
  const { resolved } = mode;
  const storage = yield* SessionFamilyStorage;
  const archive = yield* SessionArchiveStorage;
  const sessions = yield* CakeSessionRuntimes;
  yield* Effect.annotateCurrentSpan({ sessionId: target.sessionId, operation });
  const family = yield* storage.familyForMember(target.sessionId).pipe(asError(operation));
  if (family && (standaloneOnly || target.sessionId !== family.parentSessionId)) {
    const message = standaloneOnly
      ? "The session is a family member; standalone resolution is not allowed"
      : `Only Session Family parent ${family.parentSessionId} can be ${resolved ? "resolved" : "restored"}`;
    return yield* resolved
      ? rejected(operation, [target.sessionId], message)
      : error(operation, message);
  }
  const location = family
    ? yield* familyMemberLocation(family, target.sessionId, operation)
    : yield* findLocation(target).pipe(asError(operation));
  const chain = (yield* catalogHandoffs().pipe(asError(operation))).get(target.sessionId);
  if (chain && chain.currentSessionId !== target.sessionId)
    return yield* error(
      operation,
      `Only the current session ${chain.currentSessionId} can change lifecycle.`,
    );
  const peers = chain?.sessionIds.slice(0, -1) ?? [];
  const ids = family ? familyMembers(family) : [target.sessionId];
  const members = yield* Effect.forEach(ids, (sessionId) =>
    Effect.gen(function* () {
      const member =
        family && sessionId !== target.sessionId
          ? yield* familyMemberLocation(family, sessionId, operation)
          : location;
      return { sessionId, ...member };
    }),
  );
  const namespace = yield* archive
    .locate(target.sessionId, archiveLocation(location))
    .pipe(asError(operation));
  if (!namespace)
    return yield* resolved
      ? rejected(operation, ids, "Activate a Draft before resolving it")
      : error(operation, "Only a resolved Project Session can be restored");
  const runtimeError = (cause: SessionRuntimeError) =>
    cause.reason === "resolution-blocked"
      ? rejected(operation, ids, cause.message)
      : error(operation, cause.message);
  // Pi queue leases precede the family admission lock; cold Pi sessions aren't opened.
  const prepared =
    resolved && namespace === "active"
      ? yield* sessions.prepareResolution(members).pipe(Effect.mapError(runtimeError))
      : undefined;
  yield* storage
    .withMemberLock(
      target.sessionId,
      Effect.gen(function* () {
        const currentOwner = (yield* catalogHandoffs().pipe(asError(operation))).get(
          target.sessionId,
        );
        if (currentOwner && currentOwner.currentSessionId !== target.sessionId)
          return yield* error(operation, "Session was handed off. Use the current session.");
        const current = yield* storage.familyForMember(target.sessionId);
        const currentIds = current ? familyMembers(current) : [target.sessionId];
        if (
          current?.familyId !== family?.familyId ||
          currentIds.length !== ids.length ||
          !ids.every((id) => currentIds.includes(id))
        ) {
          const message = "Session Family membership changed. Retry the lifecycle operation.";
          return yield* resolved ? rejected(operation, ids, message) : error(operation, message);
        }
        const currentNamespace = yield* archive.locate(target.sessionId, archiveLocation(location));
        const publishFamily = family
          ? (yield* SessionCatalogChanges)
              .publish({
                _tag: "ProjectSessionsTransitioned",
                sessions: [
                  { sessionId: target.sessionId, workingDirectory: location.workingDirectory },
                ],
                projectPath: location.projectPath,
                resolved,
              })
              .pipe(asError(operation))
          : undefined;
        if (!mode.resolved) {
          if (!currentNamespace)
            return yield* error(operation, "Only a resolved Project Session can be restored");
          // The archive can have committed before a later bookkeeping write failed.
          if (currentNamespace === "resolved") {
            if ((yield* storage.state()).pendingWithdrawals?.some((id) => ids.includes(id)))
              yield* storage.fenceResolution(ids, false);
            yield* subagentLifetime.clearWorkerResolutionFence(target.sessionId);
          }
          const restoredDirectories = new Set<string>();
          for (const member of members) {
            if (!restoredDirectories.has(member.workingDirectory)) {
              yield* managedWorktrees
                .restoreResolved(member.workingDirectory)
                .pipe(asError(operation));
              restoredDirectories.add(member.workingDirectory);
            }
            // Normalize older per-child archives without assigning children lifecycle state.
            if (member.sessionId !== target.sessionId)
              yield* projectSessionLocations
                .restore(member.sessionId, member)
                .pipe(asError(operation));
          }
          yield* restoreAuthority(target.sessionId, location, operation, !family && publish, peers);
          if (publishFamily) yield* publishFamily;
          if (publish)
            for (const peer of peers)
              yield* publishCatalogChange(peer, location, false).pipe(asError(operation));
          return;
        }
        const commit = archiveAuthority(target.sessionId, location, operation, {
          publish: !family && publish,
          ...(publishFamily ? { afterCommit: publishFamily } : null),
          resolvedSessionIds: [...ids, ...peers],
          peers,
          resolvedBy: options.resolvedBy,
        }).pipe(
          Effect.andThen(
            publish
              ? Effect.forEach(
                  peers,
                  (peer) => publishCatalogStatus(peer, location, true).pipe(asError(operation)),
                  { discard: true },
                )
              : Effect.void,
          ),
        );
        if (currentNamespace === "active") {
          if (!prepared)
            return yield* error(
              operation,
              "The session was restored during Resolve. Retry Resolve.",
            );
          yield* subagentLifetime
            .withIdleWorkersForResolution(ids, (release) =>
              Effect.gen(function* () {
                const fence = Effect.gen(function* () {
                  yield* storage.fenceResolution(ids, true).pipe(asError(operation));
                  for (const request of (yield* storage.state().pipe(asError(operation)))
                    .autoMergeRequests ?? []) {
                    if (
                      ids.includes(request.sessionId) &&
                      request.readyToMerge &&
                      request.state !== "landed"
                    )
                      yield* storage
                        .invalidateAutoMerge(
                          request.workspacePath,
                          request.id,
                          withdrawnByResolution,
                        )
                        .pipe(asError(operation));
                  }
                });
                const { coordination } = mode;
                yield* prepared
                  .withdraw(fence, reconcileResolution(storage, coordination, operation))
                  .pipe(
                    Effect.mapError((cause) =>
                      cause instanceof ProjectSessionError ? cause : runtimeError(cause),
                    ),
                  );
                yield* release.pipe(asError(operation));
                // The family root archive commits the whole tree. Children remain in place.
                yield* commit;
              }).pipe(Effect.uninterruptible),
            )
            .pipe(
              Effect.mapError((cause) =>
                cause._tag === "SubagentError" ? rejected(operation, ids, cause.message) : cause,
              ),
            );
        } else {
          yield* commit;
        }
        yield* cleanupResolved(members, [...ids, ...peers], operation);
      }),
    )
    .pipe(asLifecycleError(operation));
}, Effect.scoped);

export const resolve = Effect.fn("ProjectSessions.resolve")(function* (
  target: ProjectSessionTarget,
  options?: ResolutionOptions,
) {
  const coordination = yield* SessionCoordination;
  return yield* transition(target, { resolved: true, coordination }, "resolve", options);
});

export const restore = Effect.fn("ProjectSessions.restore")((target: ProjectSessionTarget) =>
  transition(target, { resolved: false }, "restore").pipe(asError("restore")),
);

/** Deferred fork-and-resolve may not acquire authority over a new Session Family. */
export const resolveDeferredStandalone = Effect.fn("ProjectSessions.resolveDeferredStandalone")(
  function* (target: ProjectSessionTarget) {
    const coordination = yield* SessionCoordination;
    return yield* transition(
      target,
      { resolved: true, coordination },
      "resolveDeferredStandalone",
      {},
      true,
      true,
    );
  },
);

/** Discovers and resolves every active Project Session in one Working Directory sequentially. */
export const resolveWorkingDirectory = Effect.fn("ProjectSessions.resolveWorkingDirectory")(
  function* (workingDirectory: string) {
    const locations = (yield* projectSessionLocations
      .locations({ includeInactive: true })
      .pipe(asError("resolveWorkingDirectory"))).filter(
      (location) => location.workingDirectory === workingDirectory,
    );
    const [location, ...collisions] = locations;
    if (!location || collisions.length > 0)
      return yield* error(
        "resolveWorkingDirectory",
        !location
          ? `Cake could not find Working Directory ${workingDirectory}`
          : `Working Directory collision detected: ${workingDirectory}`,
      );
    const archive = yield* SessionArchiveStorage;
    const excluded = yield* archive
      .resolvedIds(archiveLocation(location))
      .pipe(asError("resolveWorkingDirectory"));
    const activeSessionIds = yield* (yield* CakeSessionRuntimes)
      .sessionIds({
        workingDirectory,
        sessionDirectory: location.sessionDirectory,
        excludedSessionIds: [...excluded],
      })
      .pipe(
        Stream.runCollect,
        Effect.map((items) => Array.from(items)),
        asError("resolveWorkingDirectory"),
      );
    const families = yield* (yield* SessionFamilyStorage)
      .list()
      .pipe(asError("resolveWorkingDirectory"));
    const familyByMember = new Map(
      families.flatMap((family) => familyMembers(family).map((id) => [id, family] as const)),
    );
    const targets: Array<{
      sessionId: string;
      sessionIds: string[];
      workingDirectory: string;
      family: boolean;
    }> = [];
    const selected = new Set<string>();
    const handoffs = yield* catalogHandoffs().pipe(asError("resolveWorkingDirectory"));
    for (const activeSessionId of activeSessionIds) {
      const chain = handoffs.get(activeSessionId);
      if (chain && chain.currentSessionId !== activeSessionId) continue;
      const family = familyByMember.get(activeSessionId);
      if (
        family &&
        (yield* resolutionNamespace(family.parentSessionId, {
          cwd: family.workingDirectory,
          activeRoot: location.sessionDirectory,
          resolvedRoot: location.resolvedSessionDirectory,
        }).pipe(asError("resolveWorkingDirectory"))) === "resolved"
      )
        continue;
      const sessionId = family?.parentSessionId ?? activeSessionId;
      if (selected.has(sessionId)) continue;
      const sessionIds = family
        ? familyMembers(family)
        : chain
          ? [...chain.sessionIds]
          : [sessionId];
      for (const id of sessionIds) selected.add(id);
      targets.push({
        sessionId,
        sessionIds,
        workingDirectory: family?.workingDirectory ?? workingDirectory,
        family: family !== undefined,
      });
    }
    const resolvedSessionIds: string[] = [];
    const standaloneResolvedIds: string[] = [];
    const failures: WorkingDirectoryResolutionFailure[] = [];
    const cleanupFailures: ResolutionCleanupFailed[] = [];
    const coordination = yield* SessionCoordination;
    for (const target of targets) {
      const outcome = yield* transition(
        { sessionId: target.sessionId, workingDirectory: target.workingDirectory },
        { resolved: true, coordination },
        "resolveWorkingDirectory",
        {},
        false,
      ).pipe(Effect.result);
      if (outcome._tag === "Failure" && outcome.failure._tag !== "ResolutionCleanupFailed") {
        failures.push({ sessionIds: target.sessionIds, message: outcome.failure.message });
      } else {
        if (outcome._tag === "Failure" && outcome.failure._tag === "ResolutionCleanupFailed") {
          cleanupFailures.push(outcome.failure);
          resolvedSessionIds.push(...outcome.failure.resolvedSessionIds);
        } else resolvedSessionIds.push(...target.sessionIds);
        if (!target.family) standaloneResolvedIds.push(...target.sessionIds);
      }
    }
    if (standaloneResolvedIds.length > 0)
      yield* (yield* SessionCatalogChanges)
        .publish({
          _tag: "ProjectSessionsTransitioned",
          sessions: standaloneResolvedIds.map((sessionId) => ({ sessionId, workingDirectory })),
          projectPath: location.projectPath,
          resolved: true,
        })
        .pipe(asError("resolveWorkingDirectory"));
    return {
      projectPath: location.projectPath,
      workingDirectory,
      resolvedSessionIds,
      failures,
      cleanupFailures,
    };
  },
);

export const deleteResolved = Effect.fn("ProjectSessions.deleteResolved")(function* (
  sessionId: string,
) {
  const operation = "deleteResolved";
  if ((yield* catalogHandoffs().pipe(asError(operation))).has(sessionId))
    return yield* error(operation, "Linked sessions cannot be deleted individually.");
  const families = yield* SessionFamilyStorage;
  if (yield* families.familyForMember(sessionId).pipe(asError(operation)))
    return yield* error(operation, "Individual Session Family members cannot be deleted");
  const archive = yield* SessionArchiveStorage;
  const entry = yield* archive.resolvedProjectEntry(sessionId).pipe(asError(operation));
  if (!entry) return yield* error(operation, "Only resolved project sessions can be deleted");
  yield* subagentLifetime.releaseParent(sessionId).pipe(asError(operation));
  yield* archive.deleteResolvedProject(sessionId).pipe(asError(operation));
  yield* Effect.logInfo("Session deleted", { sessionId });
  const garbageCollector = yield* ArtifactGarbageCollector;
  yield* Effect.gen(function* () {
    yield* subagentLifetime.deleteOwned(sessionId).pipe(asError(operation));
    yield* (yield* CakeSessionRuntimes).forgetRecovery(sessionId).pipe(asError(operation));
    yield* families.forgetDeletedSessions([sessionId]).pipe(asError(operation));
    yield* artifacts.deleteSession(entry.workingDirectory, sessionId).pipe(asError(operation));
    yield* reviews.deleteSession(entry.workingDirectory, sessionId).pipe(asError(operation));
    yield* (yield* ProjectAccess).forgetSessionLocation(sessionId).pipe(asError(operation));
    yield* forgetProjectSessions([sessionId]).pipe(asError(operation));
    yield* (yield* SessionCatalogChanges)
      .publish({ _tag: "ProjectSessionRemoved", sessionId, projectPath: entry.projectPath })
      .pipe(asError(operation));
  }).pipe(Effect.ensuring(garbageCollector.request()));
});

export const deleteProjectSessions = Effect.fn("ProjectSessions.deleteProjectSessions")(function* (
  projectPath: string,
  records: ReadonlyArray<WorktreeRecord>,
) {
  const operation = "deleteProjectSessions";
  const archive = yield* SessionArchiveStorage;
  const sessions = yield* CakeSessionRuntimes;
  const catalogs = yield* SessionCatalogChanges;
  const access = yield* ProjectAccess;
  const configuration = yield* ProjectSessionConfiguration;
  const families = yield* SessionFamilyStorage;
  const garbageCollector = yield* ArtifactGarbageCollector;
  const projectFamilies = (yield* families.list().pipe(asError(operation))).filter(
    (family) => family.projectPath === projectPath,
  );
  const workingDirectories = [
    projectPath,
    ...records
      .filter((record) => record.projectPath === projectPath)
      .map((record) => record.worktreePath),
  ];
  const forgotten = new Set<string>();
  const deleteRelated = Effect.fn("ProjectSessions.deleteRelated")(function* (
    workingDirectory: string,
    sessionId: string,
  ) {
    yield* sessions.forgetRecovery(sessionId).pipe(asError(operation));
    yield* artifacts.deleteSession(workingDirectory, sessionId).pipe(asError(operation));
    yield* reviews.deleteSession(workingDirectory, sessionId).pipe(asError(operation));
    forgotten.add(sessionId);
    yield* catalogs
      .publish({ _tag: "ProjectSessionRemoved", sessionId, projectPath })
      .pipe(asError(operation));
  });
  for (const workingDirectory of workingDirectories) {
    yield* sessions
      .catalog({ workingDirectory, sessionDirectory: configuration.sessionDirectory })
      .pipe(
        Stream.runForEach((session) =>
          Effect.gen(function* () {
            yield* subagentLifetime.releaseParent(session.id).pipe(asError(operation));
            yield* archive
              .delete(session.id, {
                cwd: workingDirectory,
                activeRoot: configuration.sessionDirectory,
                resolvedRoot: configuration.resolvedSessionDirectory,
              })
              .pipe(asError(operation));
            yield* subagentLifetime.deleteOwned(session.id).pipe(asError(operation));
            yield* deleteRelated(workingDirectory, session.id).pipe(
              Effect.ensuring(garbageCollector.request()),
            );
          }),
        ),
        asError(operation),
      );
  }
  yield* archive.resolvedProjects(projectPath).pipe(
    Stream.runForEach((entry) =>
      Effect.gen(function* () {
        yield* subagentLifetime.releaseParent(entry.sessionId).pipe(asError(operation));
        yield* archive.deleteResolvedProject(entry.sessionId).pipe(asError(operation));
        yield* subagentLifetime.deleteOwned(entry.sessionId).pipe(asError(operation));
        yield* deleteRelated(entry.workingDirectory, entry.sessionId).pipe(
          Effect.ensuring(garbageCollector.request()),
        );
      }),
    ),
    asError(operation),
  );
  if (forgotten.size > 0) {
    const sessionIds = [...forgotten];
    yield* families.forgetDeletedSessions(sessionIds).pipe(asError(operation));
    yield* forgetProjectSessions(sessionIds).pipe(asError(operation));
    yield* Effect.forEach(sessionIds, (id) =>
      access.forgetSessionLocation(id).pipe(asError(operation)),
    );
  }
  // Session deletion removes direct links only. Family links remain effective while
  // any member survives and are removed only after the permanent family record commits.
  yield* families
    .removeProject(projectPath, projectChatSessionId(projectPath))
    .pipe(asError(operation));
  yield* Effect.forEach(
    projectFamilies,
    (family) => artifacts.deleteFamily(family.familyId).pipe(asError(operation)),
    { discard: true },
  ).pipe(Effect.ensuring(garbageCollector.request()));
});

/** Validates and assigns the ordered labels for one active Project Session. */
export const setWorkflowSessionLabels = Effect.fn("ProjectSessions.setWorkflowSessionLabels")(
  function* (input: {
    readonly projectPath: string;
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly labelIds: ReadonlyArray<string>;
  }) {
    const state = yield* getState().pipe(asError("setWorkflowSessionLabels"));
    const project = state.projects.find((candidate) => candidate.path === input.projectPath);
    if (!project) return yield* error("setWorkflowSessionLabels", "That Project is not registered");
    const workflow = project.workflow ?? defaultProjectWorkflow();
    const availableIds = new Set(
      [...state.globalSessionLabels, ...workflow.labels].map((label) => label.id),
    );
    if (input.labelIds.some((labelId) => !availableIds.has(labelId)))
      return yield* error("setWorkflowSessionLabels", "A selected label no longer exists");
    const target = { sessionId: input.sessionId, workingDirectory: input.workingDirectory };
    const location = yield* findLocation(target).pipe(asError("setWorkflowSessionLabels"));
    if (location.projectPath !== input.projectPath)
      return yield* error(
        "setWorkflowSessionLabels",
        "That session does not belong to this Project",
      );
    const namespace = yield* resolutionNamespace(input.sessionId, archiveLocation(location)).pipe(
      asError("setWorkflowSessionLabels"),
    );
    if (namespace !== "active")
      return yield* error(
        "setWorkflowSessionLabels",
        "Only active sessions can have their labels changed",
      );
    return yield* setProjectSessionLabels(input.projectPath, input.sessionId, input.labelIds).pipe(
      asError("setWorkflowSessionLabels"),
    );
  },
);
