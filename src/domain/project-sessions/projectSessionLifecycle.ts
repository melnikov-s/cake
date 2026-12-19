import { Effect, Stream } from "effect";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { completeLinkedForProject, recordLifecycle } from "../projects/projectTodoResolution";
import {
  ResolutionRejected,
  ResolutionCleanupFailed,
  type ResolutionCleanupFailure,
  type ProjectSessionResolutionDomainFailure,
  type WorkingDirectoryResolutionFailure,
} from "../../contracts/project-sessions/project-session-resolution";
import * as artifacts from "../artifacts/artifacts";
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
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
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
      message: `Sessions resolved, but checkout cleanup needs attention: ${cleanupFailures.map((failure) => `${failure.workingDirectory}: ${failure.message}`).join("; ")} Retry with Delete Resolved Worktrees in the project menu.`,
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

const assertResolvable = Effect.fn("ProjectSessions.assertResolvable")(function* (
  sessionId: string,
  workingDirectory: string,
  sessionDirectory: string,
  operation: string,
  preserveWork = false,
  cancelStopped = false,
) {
  if (preserveWork) yield* subagentLifetime.assertParentIdle(sessionId).pipe(asError(operation));
  const status = yield* (yield* CakeSessionRuntimes)
    .currentStatus({ sessionId, workingDirectory, sessionDirectory })
    .pipe(asError(operation));
  const stopped = cancelStopped && status?.latestTurnOutcome === "aborted";
  if (status?.streaming || (status?.pending && !stopped))
    return yield* rejected(
      operation,
      [sessionId],
      "Cake cannot resolve a Project Session while its turn is active or input is pending",
    );
  if (status && !status.persisted)
    return yield* rejected(operation, [sessionId], "Cake cannot resolve an empty Project Session");
  return stopped;
});

const archiveAuthority = Effect.fn("ProjectSessions.archiveAuthority")(function* (
  sessionId: string,
  location: ProjectSessionLocation,
  operation: string,
  publish = true,
  afterCommit?: Effect.Effect<void, ProjectSessionError>,
  resolvedSessionIds: readonly string[] = [sessionId],
) {
  const archive = yield* SessionArchiveStorage;
  const namespace = yield* archive
    .locate(sessionId, archiveLocation(location))
    .pipe(asError(operation));
  if (!namespace)
    return yield* rejected(operation, [sessionId], "Activate a Draft before resolving it");
  yield* subagentLifetime.releaseParent(sessionId).pipe(asError(operation));
  // Finish the short authority/publication sequence even if the caller leaves.
  // Checkout cleanup remains interruptible and is not part of this commit.
  yield* Effect.gen(function* () {
    if (namespace === "active") {
      yield* projectSessionLocations.archive(sessionId, location).pipe(asError(operation));
      yield* recordActivity({
        kind: "resolution",
        title:
          resolvedSessionIds.length > 1 ? "Session Family resolved" : "Project Session resolved",
        sessionId,
        projectPath: location.projectPath,
      });
    }
    const families = yield* SessionFamilyStorage;
    if (
      (yield* families.state()).boardDeliveries?.some(
        (item) =>
          item.recipientSessionId === sessionId && ["pending", "deferred"].includes(item.status),
      )
    )
      yield* families.setBoardDeliveryPaused(sessionId, true).pipe(asError(operation));
    // Every entry point (merge-and-resolve, auto-merge, sessions.resolve, Done) commits here, so
    // no review/merge/resolve/next-step decision outlives the work it asked about.
    yield* families.closeResolvedCompletions(resolvedSessionIds).pipe(asError(operation));
    yield* setSessionUnread(sessionId, false).pipe(asError(operation));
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
) {
  const archive = yield* SessionArchiveStorage;
  const namespace = yield* archive
    .locate(sessionId, archiveLocation(location))
    .pipe(asError(operation));
  if (!namespace) return yield* error(operation, "Only a resolved Project Session can be restored");
  const restored =
    namespace === "resolved"
      ? yield* projectSessionLocations.restore(sessionId, location).pipe(asError(operation))
      : location;
  if (publish) {
    yield* publishCatalogStatus(sessionId, restored, false).pipe(asError(operation));
    yield* publishCatalogChange(sessionId, restored, false).pipe(asError(operation));
  }
  if (namespace === "resolved") {
    yield* recordLifecycle(location.projectPath, sessionId, false).pipe(asError(operation));
    yield* completeLinkedForProject(location.projectPath).pipe(asError(operation));
  }
  return restored;
});

interface ResolutionOptions {
  readonly preserveWork?: boolean;
  readonly userInitiated?: boolean;
}

const transitionFamily = Effect.fn("ProjectSessions.transitionFamily")(function* (
  family: SessionFamily,
  resolved: boolean,
  operation: string,
  { preserveWork = false, userInitiated = false }: ResolutionOptions,
  automaticSessionId?: string,
) {
  const storage = yield* SessionFamilyStorage;
  yield* storage
    .withMemberLock(
      family.parentSessionId,
      Effect.gen(function* () {
        const current = yield* storage.familyForMember(family.parentSessionId);
        if (!current) return yield* error(operation, "The Session Family no longer exists");
        const state = yield* storage.state();

        const members = yield* Effect.forEach(familyMembers(current), (sessionId) =>
          familyMemberLocation(current, sessionId, operation).pipe(
            Effect.map((location) => ({ sessionId, location })),
          ),
        );
        if (resolved) {
          const stopped: Array<ProjectSessionLocation & { sessionId: string }> = [];
          for (const { sessionId, location } of members) {
            const canCancel = yield* assertResolvable(
              sessionId,
              location.workingDirectory,
              location.sessionDirectory,
              operation,
              preserveWork,
              userInitiated,
            );
            if (canCancel) stopped.push({ ...location, sessionId });
          }
          const memberIds = new Set(members.map(({ sessionId }) => sessionId));
          // This authorized automatic resolution does not depend on Project Chat
          // receiving the root's own settled result. Child outcomes still block.
          const projectChat = projectChatSessionId(current.projectPath);
          const outstanding = state.turns.filter(
            (turn) =>
              memberIds.has(turn.sessionId) &&
              !turn.reported &&
              !(
                turn.sessionId === automaticSessionId &&
                turn.sessionId === current.parentSessionId &&
                turn.senderSessionId === projectChat &&
                turn.outcome !== undefined
              ),
          );
          const blocked = rejected(
            operation,
            [...memberIds],
            "The Session Family has an undelivered child outcome",
          );
          if (
            outstanding.some(
              (turn) =>
                turn.outcome ||
                turn.report ||
                turn.deliveryTurnId ||
                turn.replyMessageIds?.length ||
                turn.deliveryError ||
                turn.deliveryFailureCount ||
                !stopped.some((member) => member.sessionId === turn.sessionId),
            )
          )
            return yield* blocked;
          // Stop intentionally parks queued input for a later restart. Only a human
          // resolving this family is also withdrawing those requests, not their results.
          if (stopped.length) {
            for (const sessionId of memberIds)
              yield* subagentLifetime.assertParentIdle(sessionId).pipe(asError(operation));
            const sessions = yield* CakeSessionRuntimes;
            yield* sessions.cancelStoppedInputs(stopped, (records) =>
              Effect.gen(function* () {
                for (const record of records) {
                  for (const input of record.inputs) {
                    const message = parseCrossSessionMessage(input.text)?.metadata;
                    if (message?.replyToMessageId || message?.generatedNotice)
                      return yield* blocked;
                  }
                }
                for (const turn of outstanding) {
                  const record = records.find((item) => item.sessionId === turn.sessionId);
                  if (
                    !record?.inputs.some((input) => input.turnId === turn.turnId) &&
                    !record?.canceledInputIds?.includes(turn.turnId)
                  )
                    return yield* blocked;
                }
                if (outstanding.length && !(yield* storage.withdrawStoppedTurns(outstanding)))
                  return yield* rejected(
                    operation,
                    [...memberIds],
                    "A family reply changed. Retry Resolve.",
                  );
              }),
            );
          }
        }
        const rootLocation = yield* familyMemberLocation(
          current,
          current.parentSessionId,
          operation,
        );
        const publishResolution = (yield* SessionCatalogChanges)
          .publish({
            _tag: "ProjectSessionsTransitioned",
            sessions: [
              { sessionId: current.parentSessionId, workingDirectory: current.workingDirectory },
            ],
            projectPath: current.projectPath,
            resolved,
          })
          .pipe(asError(operation));
        if (resolved) {
          for (const { sessionId } of members) {
            if (sessionId === current.parentSessionId) continue;
            yield* subagentLifetime.releaseParent(sessionId).pipe(asError(operation));
            yield* setSessionUnread(sessionId, false).pipe(asError(operation));
          }
          // One durable authority change resolves the whole tree. Children stay
          // in place; no member-by-member lifecycle synchronization is needed.
          yield* archiveAuthority(
            current.parentSessionId,
            rootLocation,
            operation,
            false,
            publishResolution,
            members.map(({ sessionId }) => sessionId),
          );
          if (!preserveWork)
            yield* cleanupResolved(
              members.map(({ location }) => location),
              members.map(({ sessionId }) => sessionId),
              operation,
            );
        } else {
          const restoredDirectories = new Set<string>();
          for (const { sessionId, location } of members) {
            if (!restoredDirectories.has(location.workingDirectory)) {
              yield* managedWorktrees
                .restoreResolved(location.workingDirectory)
                .pipe(asError(operation));
              restoredDirectories.add(location.workingDirectory);
            }
            // Older installations may have archived child transcripts. Normalize
            // their storage without assigning them any lifecycle state.
            if (sessionId !== current.parentSessionId)
              yield* projectSessionLocations.restore(sessionId, location).pipe(asError(operation));
          }
          // Keep the family resolved until every required checkout is ready.
          yield* restoreAuthority(current.parentSessionId, rootLocation, operation, false);
          yield* publishResolution;
        }
      }),
    )
    .pipe(asLifecycleError(operation));
});

const transitionStandalone = Effect.fn("ProjectSessions.transitionStandalone")(function* (
  target: ProjectSessionTarget,
  resolved: boolean,
  operation: string,
  publish = true,
  preserveWork = false,
) {
  const storage = yield* SessionFamilyStorage;
  yield* storage
    .withMemberLock(
      target.sessionId,
      Effect.gen(function* () {
        if (yield* storage.familyForMember(target.sessionId)) {
          const message =
            "The session became a family member; standalone resolution is no longer allowed";
          return yield* resolved
            ? rejected(operation, [target.sessionId], message)
            : error(operation, "The session became a family parent; retry the family operation");
        }
        const location = yield* findLocation(target).pipe(asError(operation));
        const archive = yield* SessionArchiveStorage;
        const namespace = yield* archive
          .locate(target.sessionId, archiveLocation(location))
          .pipe(asError(operation));
        if (resolved) {
          if (!namespace)
            return yield* rejected(
              operation,
              [target.sessionId],
              "Activate a Draft before resolving it",
            );
          if (namespace === "active")
            yield* assertResolvable(
              target.sessionId,
              location.workingDirectory,
              location.sessionDirectory,
              operation,
              preserveWork,
            );
          yield* archiveAuthority(target.sessionId, location, operation, publish);
          if (!preserveWork) yield* cleanupResolved([location], [target.sessionId], operation);
        } else {
          if (!namespace)
            return yield* error(operation, "Only a resolved Project Session can be restored");
          yield* managedWorktrees
            .restoreResolved(location.workingDirectory)
            .pipe(asError(operation));
          yield* restoreAuthority(target.sessionId, location, operation, publish);
        }
      }),
    )
    .pipe(asLifecycleError(operation));
});

const transition = Effect.fn("ProjectSessions.transitionLifecycle")(function* (
  target: ProjectSessionTarget,
  resolved: boolean,
  operation: string,
  options: ResolutionOptions = {},
  publish = true,
  automaticSessionId?: string,
) {
  const storage = yield* SessionFamilyStorage;
  const family = yield* storage.familyForMember(target.sessionId).pipe(asError(operation));
  if (!family)
    return yield* transitionStandalone(target, resolved, operation, publish, options.preserveWork);
  if (target.sessionId !== family.parentSessionId) {
    const message = `Only Session Family parent ${family.parentSessionId} can be ${resolved ? "resolved" : "restored"}`;
    return yield* resolved
      ? rejected(operation, [target.sessionId], message)
      : error(operation, message);
  }
  const location = yield* familyMemberLocation(family, family.parentSessionId, operation);
  const archive = yield* SessionArchiveStorage;
  const namespace = yield* archive
    .locate(family.parentSessionId, archiveLocation(location))
    .pipe(asError(operation));
  if (!namespace)
    return yield* resolved
      ? rejected(operation, familyMembers(family), "Activate a Draft before resolving it")
      : error(operation, "Only a resolved Project Session can be restored");
  yield* transitionFamily(family, resolved, operation, options, automaticSessionId);
});

/** To-do Done preserves work: reject active workers and retain checkouts, using the same
 * session resolution authority and safety checks. Other resolution entry points are unchanged. */
export const resolve = Effect.fn("ProjectSessions.resolve")(
  (target: ProjectSessionTarget, options?: ResolutionOptions) =>
    transition(target, true, "resolve", options),
);

export const restore = Effect.fn("ProjectSessions.restore")((target: ProjectSessionTarget) =>
  transition(target, false, "restore").pipe(asError("restore")),
);

/** Recheck standalone admission under the same lock as the shared transition. */
export const resolveDeferredStandalone: (
  target: ProjectSessionTarget,
) => Effect.Effect<
  void,
  ProjectSessionError | ProjectSessionResolutionDomainFailure,
  Effect.Services<ReturnType<typeof resolve>>
> = Effect.fn("ProjectSessions.resolveDeferredStandalone")((target: ProjectSessionTarget) =>
  transitionStandalone(target, true, "resolveDeferredStandalone"),
);

/** Discovers and resolves every active Project Session in one Working Directory sequentially. */
export const resolveWorkingDirectory = Effect.fn("ProjectSessions.resolveWorkingDirectory")(
  function* (workingDirectory: string, automaticSessionId?: string) {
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
    for (const activeSessionId of activeSessionIds) {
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
      const sessionIds = family ? familyMembers(family) : [sessionId];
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
    for (const target of targets) {
      const outcome = yield* transition(
        { sessionId: target.sessionId, workingDirectory: target.workingDirectory },
        true,
        "resolveWorkingDirectory",
        {},
        false,
        automaticSessionId,
      ).pipe(Effect.result);
      if (outcome._tag === "Failure" && outcome.failure._tag !== "ResolutionCleanupFailed") {
        failures.push({ sessionIds: target.sessionIds, message: outcome.failure.message });
      } else {
        if (outcome._tag === "Failure" && outcome.failure._tag === "ResolutionCleanupFailed") {
          cleanupFailures.push(outcome.failure);
          resolvedSessionIds.push(...outcome.failure.resolvedSessionIds);
        } else resolvedSessionIds.push(...target.sessionIds);
        if (!target.family) standaloneResolvedIds.push(target.sessionId);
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
  const families = yield* SessionFamilyStorage;
  if (yield* families.familyForMember(sessionId).pipe(asError(operation)))
    return yield* error(operation, "Individual Session Family members cannot be deleted");
  const archive = yield* SessionArchiveStorage;
  const entry = yield* archive.resolvedProjectEntry(sessionId).pipe(asError(operation));
  if (!entry) return yield* error(operation, "Only resolved project sessions can be deleted");
  yield* subagentLifetime.releaseParent(sessionId).pipe(asError(operation));
  yield* archive.deleteResolvedProject(sessionId).pipe(asError(operation));
  const garbageCollector = yield* ArtifactGarbageCollector;
  yield* Effect.gen(function* () {
    yield* subagentLifetime.deleteOwned(sessionId).pipe(asError(operation));
    yield* (yield* CakeSessionRuntimes).forgetRecovery(sessionId).pipe(asError(operation));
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
    yield* forgetProjectSessions(sessionIds).pipe(asError(operation));
    yield* Effect.forEach(sessionIds, (id) =>
      access.forgetSessionLocation(id).pipe(asError(operation)),
    );
  }
  // Session deletion removes direct links only. Family links remain effective while
  // any member survives and are removed only after the permanent family record commits.
  yield* families.removeProject(projectPath).pipe(asError(operation));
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
