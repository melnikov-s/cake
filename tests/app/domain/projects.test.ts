import { makeSubagentStorageTestLayer } from "../helpers/subagentStorageFixture";
import type * as FileSystemPromises from "node:fs/promises";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { describe, expect, vi } from "vitest";
import * as projects from "../../../src/domain/projects/projects";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { upsertProject } from "../../../src/domain/application/application";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { ArtifactGarbageCollector } from "../../../src/services/artifacts/ArtifactGarbageCollector";
import { ProjectSessionRuntimeHost } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import { SubagentEnvironment } from "../../../src/services/subagents/SubagentEnvironment";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { Terminal } from "../../../src/services/terminal/Terminal";
import { ClientWorkspaces } from "../../../src/services/clients/ClientWorkspaces";
import { ClientWorkspacesLive } from "../../../src/services/clients/ClientWorkspacesLive";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import { makeProjectAccessLive } from "../../../src/services/projects/ProjectAccessLive";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";

// Keep real workspace-selection policy; replace only the OS lookups.
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof FileSystemPromises>()),
  realpath: async (path: string) => path,
  stat: async () => ({ isDirectory: () => true }),
}));

function testLayer(records: ReadonlyArray<WorktreeRecord> = []) {
  const application = ApplicationState.layer.pipe(
    Layer.provide(
      Layer.mock(ApplicationStorage, {
        load: () =>
          Effect.succeed({
            state: {
              ...defaultApplicationState(),
              utilityModel: {
                provider: "fixture",
                modelId: "utility",
                thinkingLevel: "off" as const,
              },
            },
            source: "current" as const,
          }),
        save: () => Effect.void,
      }),
    ),
  );
  const foundation = Layer.merge(
    application,
    fakeManagedWorktrees({
      records: () => Effect.succeed(records),
    }),
  );
  return Layer.mergeAll(
    foundation,
    makeProjectAccessLive({
      projectSessionDirectory: "/sessions",
      resolvedProjectSessionDirectory: "/resolved",
    }).pipe(Layer.provide(foundation)),
    ClientWorkspacesLive,
  );
}

const initialize = Effect.gen(function* () {
  yield* (yield* ApplicationState).initialize();
  const access = yield* ProjectAccess;
  yield* access.allow("/project");
  yield* access.allow("/other");
});

const chooseManager = (path: string) =>
  Effect.gen(function* () {
    yield* (yield* ApplicationState).transact((state) =>
      Effect.succeed({
        ...state,
        projects: state.projects.map((project) =>
          project.path === path ? { ...project, mergeManagerSessionId: "manager" } : project,
        ),
      }),
    );
  });

function removalFixture() {
  const stopped: string[] = [];
  const closed: string[] = [];
  const deletedFamilies: string[] = [];
  const retired: string[] = [];
  const layer = Layer.mergeAll(
    testLayer([
      {
        projectPath: "/project",
        worktreePath: "/worktree",
        branch: "feature",
        baseBranch: "main",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]),
    Layer.mock(ProjectSessionRuntimeHost, {
      stopWorkingDirectory: (path) =>
        Effect.sync(() => {
          stopped.push(path);
        }),
    }),
    Layer.mock(Terminal, {
      closeWorkingDirectory: (path) =>
        Effect.sync(() => {
          closed.push(path);
        }),
    }),
    fakeCakeSessionRuntimes({ catalog: () => Stream.empty }),
    fakeSessionArchiveStorage({ resolvedProjects: () => Stream.empty }),
    WorktreeLandingCoordinatorLive,
    fakeSessionFamilyStorage({
      withCreationLock: (_key, effect) => effect,
      retireProjectAutoMerge: (path) =>
        Effect.sync(() => {
          retired.push(path);
        }),
      list: () => Effect.succeed([]),
      removeProject: (path) =>
        Effect.sync(() => {
          deletedFamilies.push(path);
        }),
    }),
    Layer.mock(ArtifactGarbageCollector, { request: () => Effect.void }),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved",
    }),
    SessionCatalogChanges.layer,
    Layer.mock(ArtifactStorage, {}),
    Layer.mock(ReviewStorage, {
      agentSessionDirectory: () => {
        throw new Error("Unexpected review directory lookup");
      },
      reviewContextPath: () => {
        throw new Error("Unexpected review context lookup");
      },
      discussionParentContextPath: () => {
        throw new Error("Unexpected discussion context lookup");
      },
    }),
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
    Layer.mock(SubagentEnvironment, {}),
  );
  return { layer, stopped, closed, deletedFamilies, retired };
}

describe("portable Project operations", () => {
  it.effect.each([
    { deleteSessions: false, managed: false, requestedBy: "agent" as const },
    { deleteSessions: true, managed: false, requestedBy: "agent" as const },
    { deleteSessions: false, managed: true, requestedBy: "user" as const },
    { deleteSessions: true, managed: true, requestedBy: "user" as const },
  ])(
    "removal retires project/worktree associations but preserves other clients (%j)",
    ({ deleteSessions, managed, requestedBy }) => {
      const { layer, stopped, closed, deletedFamilies, retired } = removalFixture();
      return Effect.gen(function* () {
        yield* initialize;
        yield* upsertProject("/project", "Project");
        yield* upsertProject("/other", "Other");
        const access = yield* ProjectAccess;
        yield* access.allow("/worktree");
        yield* projects.activateWorkingDirectory(7, "/project");
        yield* projects.activateWorkingDirectory(8, "/worktree");
        yield* projects.activateWorkingDirectory(9, "/other");
        if (managed) yield* chooseManager("/project");
        const result = yield* projects.remove(7, {
          path: "/project",
          deleteSessions,
          requestedBy,
        });
        expect(retired).toEqual(["/project"]);
        expect(closed).toEqual(["/project", "/worktree"]);
        expect(stopped).toEqual(["/project", "/worktree"]);
        // Remove only keeps the project's session history.
        expect(deletedFamilies).toEqual(deleteSessions ? ["/project"] : []);
        expect(yield* access.isAllowed("/project")).toBe(false);
        expect(yield* access.isAllowed("/worktree")).toBe(false);
        expect(yield* access.isAllowed("/other")).toBe(true);
        const workspaces = yield* ClientWorkspaces;
        expect(workspaces.workspaceForConnection(7)).toBeUndefined();
        expect(workspaces.workspaceForConnection(8)).toBeUndefined();
        expect(workspaces.workspaceForConnection(9)).toBe("/other");
        expect(result.state.projects.map((project) => project.path)).toEqual(["/other"]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each([false, true])(
    "refuses an agent that removes a project with a merge manager before it changes anything (deleteSessions=%s)",
    (deleteSessions) => {
      const { layer, stopped, closed, deletedFamilies, retired } = removalFixture();
      return Effect.gen(function* () {
        yield* initialize;
        yield* upsertProject("/project", "Project");
        yield* chooseManager("/project");
        const access = yield* ProjectAccess;
        yield* access.allow("/worktree");
        yield* projects.activateWorkingDirectory(7, "/project");
        const application = yield* ApplicationState;
        const before = application.snapshot();
        const refused = yield* Effect.flip(
          projects.remove(7, { path: "/project", deleteSessions, requestedBy: "agent" }),
        );
        expect(refused.message).toContain("only the user can remove it");
        expect(refused.message).toContain("sidebar");
        expect({ stopped, closed, deletedFamilies, retired }).toEqual({
          stopped: [],
          closed: [],
          deletedFamilies: [],
          retired: [],
        });
        expect(application.snapshot()).toEqual(before);
        expect(before.projects[0]?.mergeManagerSessionId).toBe("manager");
        expect(yield* access.isAllowed("/project")).toBe(true);
        expect(yield* access.isAllowed("/worktree")).toBe(true);
        expect((yield* ClientWorkspaces).workspaceForConnection(7)).toBe("/project");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("project_inspection_uses_non_native_connection", () =>
    Effect.gen(function* () {
      yield* initialize;
      const workspaces = yield* ClientWorkspaces;
      const result = yield* projects.inspect(7, { requestId: "inspect", path: "/project" });
      expect(result).toEqual({ requestId: "inspect", path: "/project" });
      expect(workspaces.workspaceForConnection(7)).toBe("/project");
      expect(workspaces.workspaceForConnection(8)).toBeUndefined();
      const denied = yield* Effect.flip(
        projects.inspect(7, { requestId: "denied", path: "/unselected" }),
      );
      expect(denied.operation).toBe("authorizeWorkingDirectory");
      expect(workspaces.workspaceForConnection(7)).toBe("/project");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("activation retains authorization without requiring a native window", () =>
    Effect.gen(function* () {
      yield* initialize;
      yield* projects.activateWorkingDirectory(7, "/project");
      yield* projects.activateWorkingDirectory(8, "/other");
      const denied = yield* Effect.flip(projects.activateWorkingDirectory(7, "/unselected"));
      expect(denied.operation).toBe("authorizeWorkingDirectory");
      expect((yield* ClientWorkspaces).workspaceForConnection(7)).toBe("/project");
      expect((yield* ClientWorkspaces).workspaceForConnection(8)).toBe("/other");
    }).pipe(Effect.provide(testLayer())),
  );
});
