import { Effect, Option, Stream } from "effect";
import * as projectSessionLocations from "../project-sessions/projectSessionLocations";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  familyMemberIds,
  familyMember,
} from "../../contracts/session-families/session-family-document";
import { defaultProjectSettings } from "../../contracts/application/application-data";
import { getState } from "../application/application";
import { generateWorktreeName, utilityModelSelection } from "../utility-work/utilityWork";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import {
  SessionArchiveStorage,
  type ProjectSessionArchiveMigrationSource,
} from "../../services/storage/SessionArchiveStorage";
import { Terminal } from "../../services/terminal/Terminal";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { saveLinkedImages } from "./linkedImages";
import * as worktreeCreation from "./worktreeCreation";
import * as worktreeLifecycle from "./worktreeLifecycle";
import type { ResolvedManagedWorktreeCleanupFailure } from "../../contracts/worktrees/managed-worktree-cleanup-data";
import {
  isOpenWorktree,
  isRestorableWorktree,
} from "../../contracts/worktrees/managed-worktree-data";
import { workIn } from "./workingDirectoryWork";
import { childCheckoutsFirst } from "./worktreeRetirementOrder";

const policyError = (operation: string, cause: unknown) =>
  new ManagedWorktreeError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const requireAllowed = Effect.fn("ManagedWorktrees.requireAllowed")(function* (
  workingDirectory: string,
) {
  const access = yield* ProjectAccess;
  if (!(yield* access.isAllowed(workingDirectory)))
    return yield* new ManagedWorktreeError({
      operation: "ManagedWorktrees.requireAllowed",
      message: "Project path was not selected by the user",
    });
});

const requireRecord = Effect.fn("ManagedWorktrees.requireRecord")(function* (
  workingDirectory: string,
  allowedStates: ReadonlySet<"active" | "landed">,
) {
  const service = yield* ManagedWorktrees;
  const record = (yield* service.records()).find((candidate) => {
    const state = candidate.state ?? "active";
    return (
      candidate.worktreePath === workingDirectory &&
      ((state === "active" && allowedStates.has("active")) ||
        (state === "landed" && allowedStates.has("landed")))
    );
  });
  if (!record)
    return yield* new ManagedWorktreeError({
      operation: "ManagedWorktrees.requireRecord",
      message: "Cake could not find that worktree",
    });
  return record;
});

export const create = Effect.fn("ManagedWorktrees.create")(function* (input: {
  readonly projectPath: string;
  readonly baseWorktreePath?: string;
  readonly worktreeName?: string;
  readonly firstUserMessage?: string;
  readonly backgroundSetup?: boolean;
  /** Runs before Git creates the branch. */
  readonly onPlanned?: (branch: string) => Effect.Effect<void, ManagedWorktreeError>;
}) {
  yield* requireAllowed(input.projectPath);
  const state = yield* getState();
  let worktreeName = input.worktreeName;
  if (!worktreeName && input.firstUserMessage && state.utilityModel) {
    worktreeName = yield* generateWorktreeName({
      selection: utilityModelSelection(state.utilityModel),
      firstUserMessage: input.firstUserMessage,
    }).pipe(Effect.catch(() => Effect.succeed(undefined)));
  }
  const settings =
    state.projects.find((project) => project.path === input.projectPath)?.settings ??
    defaultProjectSettings();
  const record = yield* worktreeCreation.createCheckout(
    input.projectPath,
    input.baseWorktreePath,
    worktreeName,
    settings,
    input.backgroundSetup,
    undefined,
    input.onPlanned,
  );
  const access = yield* ProjectAccess;
  yield* access
    .allow(record.worktreePath)
    .pipe(Effect.mapError((cause) => policyError("ManagedWorktrees.create", cause)));
  return record;
});

/** Undoes `create`, also one that Cake closed in. */
export const undoCreation = Effect.fn("ManagedWorktrees.undoCreation")(function* (
  projectPath: string,
  branch: string,
) {
  const { lifecycle } = yield* worktreeLifecycle.forProject(projectPath);
  yield* (yield* ManagedWorktrees).undoCreation(projectPath, branch, lifecycle);
});

export const discard = Effect.fn("ManagedWorktrees.discard")(function* (
  workingDirectory: string,
  keepBranch: boolean,
) {
  const record = yield* requireRecord(workingDirectory, new Set(["active", "landed"]));
  yield* (yield* Terminal)
    .closeWorkingDirectory(workingDirectory)
    .pipe(Effect.mapError((cause) => policyError("ManagedWorktrees.discard", cause)));
  const { lifecycle } = yield* worktreeLifecycle.forProject(record.projectPath);
  yield* (yield* ManagedWorktrees).discard(workingDirectory, keepBranch, lifecycle);
});

const resolvedEntriesForProject = Effect.fn("ManagedWorktrees.resolvedEntriesForProject")(
  function* (projectPath: string) {
    const state = yield* getState();
    const project = state.projects.find((candidate) => candidate.path === projectPath);
    if (!project)
      return yield* new ManagedWorktreeError({
        operation: "ManagedWorktrees.resolvedEntriesForProject",
        message: "Cake could not find that Project",
      });
    yield* requireAllowed(projectPath);
    const archive = yield* SessionArchiveStorage;
    const locations = yield* projectSessionLocations
      .locations({ includeInactive: true })
      .pipe(
        Effect.mapError((cause) =>
          policyError("ManagedWorktrees.resolvedEntriesForProject", cause),
        ),
      );
    const migrationComplete = yield* archive
      .projectMigrationComplete(projectPath)
      .pipe(
        Effect.mapError((cause) =>
          policyError("ManagedWorktrees.resolvedEntriesForProject", cause),
        ),
      );
    const entries = migrationComplete
      ? archive.resolvedProjects(projectPath)
      : archive.migrateProject(
          projectPath,
          project.name,
          locations
            .filter((location) => location.projectPath === projectPath)
            .map((location) => {
              const source: ProjectSessionArchiveMigrationSource = {
                location: {
                  cwd: location.workingDirectory,
                  activeRoot: location.sessionDirectory,
                  resolvedRoot: location.resolvedSessionDirectory,
                },
              };
              if (location.managedWorktree)
                Object.assign(source, {
                  worktreeName: location.managedWorktree.branch.replace(/^agent\//, ""),
                });
              return source;
            }),
        );
    return {
      locations,
      entries: yield* entries.pipe(
        Stream.filterEffect((entry) =>
          resolutionNamespace(entry.sessionId, {
            cwd: entry.workingDirectory,
            activeRoot: entry.activeRoot,
            resolvedRoot: entry.resolvedRoot,
          }).pipe(Effect.map((namespace) => namespace === "resolved")),
        ),
        Stream.runCollect,
        Effect.map((items) => Array.from(items)),
        Effect.mapError((cause) =>
          policyError("ManagedWorktrees.resolvedEntriesForProject", cause),
        ),
      ),
    };
  },
);

const activeSessionInWorkingDirectory = Effect.fn(
  "ManagedWorktrees.activeSessionInWorkingDirectory",
)(function* (workingDirectory: string, sessionDirectory: string) {
  const runtimes = yield* CakeSessionRuntimes;
  if ((yield* workIn(workingDirectory)) !== undefined) return true;
  const families = yield* (yield* SessionFamilyStorage)
    .list()
    .pipe(
      Effect.mapError((cause) =>
        policyError("ManagedWorktrees.activeSessionInWorkingDirectory", cause),
      ),
    );
  const configuration = yield* ProjectSessionConfiguration;
  // Membership, not physical transcript placement, determines family activity.
  // This also protects children archived independently by older installations.
  for (const family of families) {
    if (
      !familyMemberIds(family).some(
        (id) => familyMember(family, id)?.workingDirectory === workingDirectory,
      )
    )
      continue;
    if (
      (yield* resolutionNamespace(family.parentSessionId, {
        cwd: family.workingDirectory,
        activeRoot: sessionDirectory,
        resolvedRoot: configuration.resolvedSessionDirectory,
      }).pipe(
        Effect.mapError((cause) =>
          policyError("ManagedWorktrees.activeSessionInWorkingDirectory", cause),
        ),
      )) !== "resolved"
    )
      return true;
  }
  const familyIds = new Set(families.flatMap(familyMemberIds));
  const resolvedIds = yield* (yield* SessionArchiveStorage)
    .resolvedIds({
      cwd: workingDirectory,
      activeRoot: sessionDirectory,
      resolvedRoot: configuration.resolvedSessionDirectory,
    })
    .pipe(
      Effect.mapError((cause) =>
        policyError("ManagedWorktrees.activeSessionInWorkingDirectory", cause),
      ),
    );
  return yield* runtimes
    .catalog({ workingDirectory, sessionDirectory, excludedSessionIds: [...resolvedIds] })
    .pipe(
      Stream.filter((session) => !familyIds.has(session.id)),
      Stream.runHead,
      Effect.map(Option.isSome),
      Effect.mapError((cause) =>
        policyError("ManagedWorktrees.activeSessionInWorkingDirectory", cause),
      ),
    );
});

const discoverResolvedForProject = Effect.fn("ManagedWorktrees.discoverResolvedForProject")(
  function* (projectPath: string) {
    const worktrees = yield* ManagedWorktrees;
    const { entries, locations } = yield* resolvedEntriesForProject(projectPath);
    const configuration = yield* ProjectSessionConfiguration;
    const families = yield* (yield* SessionFamilyStorage)
      .list()
      .pipe(
        Effect.mapError((cause) =>
          policyError("ManagedWorktrees.discoverResolvedForProject", cause),
        ),
      );
    const resolvedFamilies = yield* Effect.filter(
      families.filter((family) => family.projectPath === projectPath),
      (family) =>
        resolutionNamespace(family.parentSessionId, {
          cwd: family.workingDirectory,
          activeRoot: configuration.sessionDirectory,
          resolvedRoot: configuration.resolvedSessionDirectory,
        }).pipe(
          Effect.map((namespace) => namespace === "resolved"),
          Effect.mapError((cause) =>
            policyError("ManagedWorktrees.discoverResolvedForProject", cause),
          ),
        ),
    );
    const familyMembers = resolvedFamilies.flatMap((family) =>
      familyMemberIds(family).flatMap((id) => {
        const member = familyMember(family, id);
        return member ? [{ ...member, rootSessionId: family.parentSessionId }] : [];
      }),
    );
    const resolvedWorkingDirectories = new Set(
      [...entries, ...familyMembers].map((entry) => entry.workingDirectory),
    );
    const records = yield* worktrees.records();
    const candidates = records.filter(
      (record) =>
        record.projectPath === projectPath &&
        isOpenWorktree(record) &&
        resolvedWorkingDirectories.has(record.worktreePath),
    );
    return {
      entries,
      familyMembers,
      locations,
      workingDirectories: childCheckoutsFirst(
        candidates.map((record) => record.worktreePath),
        records,
      ),
    };
  },
);

const retained = (
  workingDirectory: string,
  cause: unknown,
): ResolvedManagedWorktreeCleanupFailure => ({
  workingDirectory,
  kind: cause instanceof ManagedWorktreeError ? (cause.retentionKind ?? "retryable") : "retryable",
  message: cause instanceof Error ? cause.message : String(cause),
});

const refuse = (message: string) =>
  new ManagedWorktreeError({
    operation: "ManagedWorktrees.cleanupResolved",
    retentionKind: "protected",
    message,
  });

const checkOwnership = Effect.fn("ManagedWorktrees.checkResolvedOwners")(
  function* (workingDirectory: string, sessionDirectory: string) {
    if (yield* activeSessionInWorkingDirectory(workingDirectory, sessionDirectory))
      return yield* refuse(
        "An active Project Session still uses this checkout. Resolve it before retrying cleanup.",
      );
    if ((yield* (yield* Terminal).runningProgramCount(workingDirectory)) > 0)
      return yield* refuse("Stop the running terminal programs before retrying cleanup.");
  },
  (effect) =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause instanceof ManagedWorktreeError
          ? cause
          : policyError("ManagedWorktrees.checkResolvedOwners", cause),
      ),
    ),
);

const admitCleanup = Effect.fn("ManagedWorktrees.admitCleanup")(function* (
  workingDirectory: string,
  sessionDirectory: string,
) {
  yield* checkOwnership(workingDirectory, sessionDirectory);
  yield* (yield* Terminal)
    .closeWorkingDirectory(workingDirectory)
    .pipe(Effect.mapError((cause) => policyError("ManagedWorktrees.cleanupResolved", cause)));
});

const directoryLocation = (
  projectPath: string,
  workingDirectory: string,
  locations: Effect.Success<ReturnType<typeof projectSessionLocations.locations>>,
) => {
  const location = locations.find(
    (candidate) =>
      candidate.projectPath === projectPath && candidate.workingDirectory === workingDirectory,
  );
  return location
    ? Effect.succeed(location)
    : Effect.fail(
        new ManagedWorktreeError({
          operation: "ManagedWorktrees.discoverResolvedForProject",
          message: `Cake could not locate Working Directory ${workingDirectory}`,
        }),
      );
};

/** A read-only preview: ownership, programs and the same Git checks as retirement. */
export const inspectResolvedForProject = Effect.fn("ManagedWorktrees.inspectResolvedForProject")(
  function* (projectPath: string) {
    const discovered = yield* discoverResolvedForProject(projectPath);
    const worktrees = yield* ManagedWorktrees;
    const workingDirectories: string[] = [];
    const blocked: ResolvedManagedWorktreeCleanupFailure[] = [];
    for (const directory of discovered.workingDirectories) {
      const result = yield* Effect.gen(function* () {
        const location = yield* directoryLocation(projectPath, directory, discovered.locations);
        yield* checkOwnership(directory, location.sessionDirectory);
        return yield* worktrees.inspectResolvedCleanup(directory);
      }).pipe(Effect.result);
      if (result._tag === "Failure") blocked.push(retained(directory, result.failure));
      else if (result.success) workingDirectories.push(directory);
    }
    return { projectPath, workingDirectories, retained: blocked };
  },
);

/** Project-scoped retry. Rediscover from archive authority after a restart; do not
 * resolve sessions again. Check children first even if the registry is unordered. */
export const discardResolvedForProject = Effect.fn("ManagedWorktrees.discardResolvedForProject")(
  function* (projectPath: string) {
    const discovered = yield* discoverResolvedForProject(projectPath);
    const { lifecycle } = yield* worktreeLifecycle.forProject(projectPath);
    const worktrees = yield* ManagedWorktrees;
    const families = yield* SessionFamilyStorage;
    const catalogs = yield* SessionCatalogChanges;
    const discardedWorkingDirectories: string[] = [];
    const failures: ResolvedManagedWorktreeCleanupFailure[] = [];
    for (const workingDirectory of discovered.workingDirectories) {
      const entries = new Map(
        [...discovered.entries, ...discovered.familyMembers]
          .filter((entry) => entry.workingDirectory === workingDirectory)
          .map((entry) => [entry.sessionId, entry]),
      );
      // Serialize against restore for the resolved owners of this directory.
      // A family root may live on another checkout, and all its members share one lock.
      const ownerIds = [
        ...new Set(
          [...entries.values()].map((entry) =>
            "rootSessionId" in entry ? entry.rootSessionId : entry.sessionId,
          ),
        ),
      ].sort();
      const cleanup = Effect.gen(function* () {
        const location = yield* directoryLocation(
          projectPath,
          workingDirectory,
          discovered.locations,
        );
        yield* checkOwnership(workingDirectory, location.sessionDirectory);
        const record = (yield* worktrees.records()).find(
          (candidate) => candidate.worktreePath === workingDirectory,
        );
        return yield* worktrees.cleanupResolved(workingDirectory, {
          lifecycle,
          ...(record
            ? { beforeRemoval: saveLinkedImages(record, location.sessionDirectory) }
            : null),
          admit: admitCleanup(workingDirectory, location.sessionDirectory),
        });
      });
      const withOwnersLocked = ownerIds.reduceRight(
        (inner, id) =>
          families
            .withMemberLock(id, inner)
            .pipe(
              Effect.mapError((cause) =>
                cause instanceof ManagedWorktreeError
                  ? cause
                  : policyError("ManagedWorktrees.cleanupResolved", cause),
              ),
            ),
        cleanup,
      );
      const outcome = yield* withOwnersLocked.pipe(Effect.result);
      if (outcome._tag === "Failure") {
        failures.push(retained(workingDirectory, outcome.failure));
        continue;
      }
      if (!outcome.success) continue;
      discardedWorkingDirectories.push(workingDirectory);
      for (const entry of entries.values()) {
        yield* catalogs.publish({
          _tag: "ProjectSessionChanged",
          sessionId: entry.sessionId,
          projectPath,
          workingDirectory,
          resolved: true,
        });
      }
    }
    return { projectPath, discardedWorkingDirectories, failures };
  },
);

/** Tries again, once after a start, what earlier cleanups kept or did not reach. */
export const retryResolved = Effect.fn("ManagedWorktrees.retryResolved")(function* () {
  const open = new Set(
    (yield* (yield* ManagedWorktrees).records())
      .filter((record) => isOpenWorktree(record) && !record.mergeBatch)
      .map((record) => record.projectPath),
  );
  for (const { path: projectPath } of (yield* getState()).projects) {
    if (!open.has(projectPath)) continue;
    yield* discardResolvedForProject(projectPath).pipe(
      Effect.flatMap(({ discardedWorkingDirectories, failures }) =>
        discardedWorkingDirectories.length || failures.length
          ? Effect.logInfo("Cake deleted the worktree folders of resolved sessions", {
              projectPath,
              deleted: discardedWorkingDirectories,
              kept: failures,
            })
          : Effect.void,
      ),
      Effect.catch((error) =>
        Effect.logWarning("Cake could not clean up the worktrees of resolved sessions", {
          projectPath,
          message: error.message,
        }),
      ),
    );
  }
});

/** Deletes a checkout once its last open Project Session has been resolved. */
export const cleanupResolved = Effect.fn("ManagedWorktrees.cleanupResolved")(function* (
  workingDirectory: string,
  sessionDirectory: string,
) {
  const worktrees = yield* ManagedWorktrees;
  const record = (yield* worktrees.records()).find(
    (candidate) => candidate.worktreePath === workingDirectory,
  );
  if (!record) return;
  if (!isOpenWorktree(record)) return;
  const { lifecycle } = yield* worktreeLifecycle.forProject(record.projectPath);
  if (yield* activeSessionInWorkingDirectory(workingDirectory, sessionDirectory)) return;

  yield* worktrees.cleanupResolved(workingDirectory, {
    lifecycle,
    beforeRemoval: saveLinkedImages(record, sessionDirectory),
    admit: admitCleanup(workingDirectory, sessionDirectory),
  });
});

/** Recreates a checkout retired by resolution before its first transcript is restored. */
export const restoreResolved = Effect.fn("ManagedWorktrees.restoreResolved")(function* (
  workingDirectory: string,
) {
  const worktrees = yield* ManagedWorktrees;
  const record = (yield* worktrees.records()).find(
    (candidate) =>
      candidate.worktreePath === workingDirectory &&
      (isRestorableWorktree(candidate) || candidate.retiringSourceCommit),
  );
  if (!record) return;
  const { lifecycle } = yield* worktreeLifecycle.forProject(record.projectPath);
  yield* worktrees.restoreResolved(workingDirectory, lifecycle);
});
