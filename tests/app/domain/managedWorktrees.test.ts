import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import { makeSubagentStorageTestLayer } from "../helpers/subagentStorageFixture";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { describe } from "vitest";
import * as managedWorktrees from "../../../src/domain/worktrees/managedWorktrees";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ApplicationState as ApplicationStateValue,
  type ProjectSettings,
} from "../../../src/contracts/application/application-data";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import {
  SessionCatalogChanges,
  type SessionCatalogChange,
} from "../../../src/services/session-catalogs/SessionCatalogChanges";
import {
  familyMember,
  type SessionFamily,
} from "../../../src/contracts/session-families/session-family-document";
import { Terminal } from "../../../src/services/terminal/Terminal";
import {
  ManagedWorktrees,
  type ManagedWorktreesService,
} from "../../../src/services/worktrees/ManagedWorktrees";
import { makeTestWorktreeService } from "../../helpers/worktree-service";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { ManagedWorktreeError } from "../../../src/contracts/worktrees/managed-worktrees-errors";

const record = (
  projectPath: string,
  worktreePath: string,
  state: WorktreeRecord["state"] = "landed",
): WorktreeRecord => ({
  projectPath,
  worktreePath,
  branch: `agent/${worktreePath.slice(1)}`,
  baseBranch: "main",
  state,
  createdAt: "2026-01-01T00:00:00.000Z",
});

const makeLayer = (options: {
  records: readonly WorktreeRecord[];
  projectPath?: string;
  family?: SessionFamily;
  familyRootResolved?: boolean;
  unrelatedActiveSession?: boolean;
  resolvedWorkingDirectories: readonly string[];
  activeWorkingDirectories?: readonly string[];
  activateAfterCatalogChecks?: Readonly<Record<string, number>>;
  runningWorkingDirectories?: readonly string[];
  /** Sessions here are resolved but still at work, as the kind says. */
  working?: Readonly<Record<string, "turn" | "background">>;
  discarded: string[];
  cleaned?: string[];
  restored?: string[];
  changes: SessionCatalogChange[];
  /** "/project" settings; absent keeps the defaults. */
  projectSettings?: ProjectSettings;
  /** Checkouts the engine keeps because they have uncommitted work. */
  retained?: readonly string[];
  cleanupOptions?: Array<Parameters<ManagedWorktreesService["cleanupResolved"]>[1]>;
}) => {
  let applicationState: ApplicationStateValue = {
    ...defaultApplicationState(),
    projects: [
      {
        path: options.projectPath ?? "/project",
        name: "Project",
        addedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
        ...(options.projectSettings ? { settings: options.projectSettings } : {}),
      },
      {
        path: "/other-project",
        name: "Other",
        addedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  };
  const catalogChecks = new Map<string, number>();
  return Layer.mergeAll(
    AgentControlTestLive,
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
    fakeApplicationState({
      current: () => Effect.succeed(applicationState),
      snapshot: () => applicationState,
      transact: (transition) =>
        transition(applicationState).pipe(
          Effect.tap((next) =>
            Effect.sync(() => {
              applicationState = next;
            }),
          ),
        ),
    }),
    fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved-sessions",
    }),
    fakeSessionFamilyStorage({
      list: () => Effect.succeed(options.family ? [options.family] : []),
      familyForMember: (id) =>
        Effect.succeed(
          options.family && familyMember(options.family, id) ? options.family : undefined,
        ),
    }),
    fakeSessionArchiveStorage({
      locate: (id, location) => {
        if (options.family && id === options.family.parentSessionId) {
          assert.equal(location.cwd, options.family.workingDirectory);
          return Effect.succeed(
            options.familyRootResolved ? ("resolved" as const) : ("active" as const),
          );
        }
        return Effect.succeed("resolved" as const);
      },
      resolvedIds: () =>
        Effect.succeed(
          new Set(options.resolvedWorkingDirectories.map((_cwd, index) => `resolved-${index}`)),
        ),
      projectMigrationComplete: () => Effect.succeed(true),
      resolvedProjects: (projectPath) =>
        Stream.fromIterable(
          options.resolvedWorkingDirectories.map((workingDirectory, index) => ({
            version: 2 as const,
            sessionId: `resolved-${index}`,
            title: `Resolved ${index}`,
            projectPath,
            projectName: "Project",
            workingDirectory,
            activeRoot: `/sessions${workingDirectory}`,
            resolvedRoot: "/resolved-sessions",
            createdAt: "2026-01-01T00:00:00.000Z",
            modifiedAt: "2026-01-02T00:00:00.000Z",
          })),
        ),
    }),
    fakeCakeSessionRuntimes({
      activeWorkingDirectories: () =>
        Effect.succeed(
          Object.entries(options.working ?? {}).flatMap(([path, kind]) =>
            kind === "turn" ? [path] : [],
          ),
        ),
      liveSessions: () =>
        Effect.succeed(
          Object.entries(options.working ?? {}).map(([workingDirectory, kind]) => ({
            sessionId: `working-${workingDirectory}`,
            workingDirectory,
            working: kind === "background",
            lastEventAt: 0,
          })),
        ),
      catalog: ({ workingDirectory }) => {
        const checks = (catalogChecks.get(workingDirectory) ?? 0) + 1;
        catalogChecks.set(workingDirectory, checks);
        const activeAfter = options.activateAfterCatalogChecks?.[workingDirectory];
        return options.activeWorkingDirectories?.includes(workingDirectory) ||
          (activeAfter !== undefined && checks > activeAfter)
          ? Stream.make({
              id:
                (!options.unrelatedActiveSession &&
                  options.family?.children.find(
                    (child) => child.workingDirectory === workingDirectory,
                  )?.sessionId) ||
                `active-${workingDirectory}`,
              title: "Active",
              created: "2026-01-01T00:00:00.000Z",
              modified: "2026-01-02T00:00:00.000Z",
              messageCount: 1,
              resolved: false,
            })
          : Stream.empty;
      },
    }),
    fakeManagedWorktrees({
      records: () => Effect.succeed(options.records),
      discard: (workingDirectory) =>
        Effect.sync(() => {
          options.discarded.push(workingDirectory);
        }),
      inspectResolvedCleanup: (workingDirectory) =>
        options.retained?.includes(workingDirectory)
          ? Effect.fail(
              new ManagedWorktreeError({
                operation: "inspect",
                retentionKind: "protected",
                message: "Checkout has uncommitted changes",
              }),
            )
          : Effect.succeed(true),
      cleanupResolved: (workingDirectory, { admit, lifecycle }) =>
        Effect.gen(function* () {
          options.cleanupOptions?.push({ lifecycle });
          if (options.retained?.includes(workingDirectory))
            return yield* new ManagedWorktreeError({
              operation: "cleanup",
              retentionKind: "protected",
              message: "Checkout has uncommitted changes",
            });
          yield* admit ?? Effect.void;
          options.cleaned?.push(workingDirectory);
          return true;
        }),
      restoreResolved: (workingDirectory) =>
        Effect.sync(() => {
          options.restored?.push(workingDirectory);
          return options.records.find((candidate) => candidate.worktreePath === workingDirectory);
        }),
    }),
    Layer.mock(Terminal, {
      runningProgramCount: (workingDirectory) =>
        Effect.succeed(options.runningWorkingDirectories?.includes(workingDirectory) ? 1 : 0),
      closeWorkingDirectory: () => Effect.void,
    }),
    Layer.mock(SessionCatalogChanges, {
      publish: (change) =>
        Effect.sync(() => {
          options.changes.push(change);
        }),
    }),
  );
};

describe("Managed Worktrees domain cleanup", () => {
  it(
    "retries a failed nested retirement after restart without touching an open checkout or re-resolving sessions",
    { timeout: 20_000 },
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "cake-resolution-cleanup-"));
      const project = join(directory, "project");
      const storage = join(directory, "worktrees.json");
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8" });
      const attempts: string[] = [];
      let fail: string | undefined;
      const newEngine = () =>
        makeTestWorktreeService(storage, undefined, async (cwd, args) => {
          if (args[0] === "worktree" && args[1] === "remove") {
            const checkout = args.at(-1) ?? "";
            attempts.push(checkout);
            if (checkout === fail) throw new Error("temporary checkout removal failure");
          }
          return git(cwd, ...args);
        });
      let engine = newEngine();
      try {
        git(directory, "init", "-b", "main", project);
        git(
          project,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--allow-empty",
          "-m",
          "base",
        );
        const parent = await engine.create(project, undefined, "target");
        const child = await engine.create(project, parent.worktreePath, "nested");
        const sibling = await engine.create(project, undefined, "sibling");
        const open = await engine.create(project, undefined, "open");
        const dirs = [parent, child, sibling, open].map(({ worktreePath }) => worktreePath);
        for (const dir of dirs) await engine.land(dir, { request: { strategy: "preserve" } });
        const authorities = makeLayer({
          projectPath: project,
          records: [],
          resolvedWorkingDirectories: dirs,
          activeWorkingDirectories: [open.worktreePath],
          changes: [],
          discarded: [],
        });
        const retry = () =>
          engine.run(
            Effect.gen(function* () {
              const actual = yield* ManagedWorktrees;
              return yield* managedWorktrees
                .discardResolvedForProject(project)
                .pipe(Effect.provideService(ManagedWorktrees, actual), Effect.provide(authorities));
            }),
          );
        fail = child.worktreePath;
        const first = await retry();
        assert.deepEqual(first.discardedWorkingDirectories, [sibling.worktreePath]);
        assert.deepEqual(
          first.failures.map(({ workingDirectory, kind }) => [workingDirectory, kind]),
          [
            [child.worktreePath, "retryable"],
            [parent.worktreePath, "protected"],
            [open.worktreePath, "protected"],
          ],
        );
        assert.deepEqual(attempts, [child.worktreePath, sibling.worktreePath]);
        await engine.dispose();
        engine = newEngine();
        fail = undefined;
        const retried = await retry();
        assert.deepEqual(retried.discardedWorkingDirectories, [
          child.worktreePath,
          parent.worktreePath,
        ]);
        assert.deepEqual(
          retried.failures.map(({ workingDirectory }) => workingDirectory),
          [open.worktreePath],
        );
        assert.deepEqual(attempts, [
          child.worktreePath,
          sibling.worktreePath,
          child.worktreePath,
          parent.worktreePath,
        ]);
        assert.equal(existsSync(open.worktreePath), true);
        assert.deepEqual((await retry()).discardedWorkingDirectories, []);
        assert.equal(attempts.length, 4);
      } finally {
        await engine.dispose();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
  for (const rootResolved of [false, true]) {
    for (const unrelatedActiveSession of [false, true]) {
      it.effect(
        `uses inherited resolution for child checkout cleanup (root: ${rootResolved}, unrelated active: ${unrelatedActiveSession})`,
        () => {
          const cleaned: string[] = [];
          const family: SessionFamily = {
            familyId: "family",
            parentSessionId: "parent",
            projectPath: "/project",
            workingDirectory: "/project",
            createdAt: "2026-01-01",
            children: [
              {
                sessionId: "child",
                parentSessionId: "parent",
                requestId: "request",
                workingDirectory: "/child-tree",
                createdAt: "2026-01-01",
              },
            ],
          };
          const expected = rootResolved && !unrelatedActiveSession ? ["/child-tree"] : [];
          return Effect.gen(function* () {
            const preview = yield* managedWorktrees.inspectResolvedForProject("/project");
            assert.deepEqual(preview.workingDirectories, expected);
            yield* managedWorktrees.cleanupResolved("/child-tree", "/sessions");
            assert.deepEqual(cleaned, expected);
          }).pipe(
            Effect.provide(
              makeLayer({
                family,
                familyRootResolved: rootResolved,
                unrelatedActiveSession,
                records: [record("/project", "/child-tree")],
                resolvedWorkingDirectories: [],
                activeWorkingDirectories: ["/child-tree"],
                cleaned,
                discarded: [],
                changes: [],
              }),
            ),
          );
        },
      );
    }
  }

  it.effect("discards a worktree", () => {
    const discarded: string[] = [];
    return Effect.gen(function* () {
      yield* managedWorktrees.discard("/worktree", false);
      assert.deepEqual(discarded, ["/worktree"]);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: [record("/project", "/worktree", "active")],
          resolvedWorkingDirectories: [],
          discarded,
          changes: [],
        }),
      ),
    );
  });

  it.effect("retires a resolved worktree", () => {
    const cleaned: string[] = [];
    return Effect.gen(function* () {
      yield* managedWorktrees.cleanupResolved("/worktree", "/sessions/worktree");
      assert.deepEqual(cleaned, ["/worktree"]);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: [record("/project", "/worktree")],
          resolvedWorkingDirectories: [],
          discarded: [],
          cleaned,
          changes: [],
        }),
      ),
    );
  });

  it.effect("recreates a resolved worktree", () => {
    const restored: string[] = [];
    return Effect.gen(function* () {
      yield* managedWorktrees.restoreResolved("/worktree");
      assert.deepEqual(restored, ["/worktree"]);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: [record("/project", "/worktree", "resolved")],
          resolvedWorkingDirectories: [],
          discarded: [],
          restored,
          changes: [],
        }),
      ),
    );
  });

  it.effect("selects eligible landed worktrees from main-owned project and session state", () => {
    const discarded: string[] = [];
    const changes: SessionCatalogChange[] = [];
    const cleaned: string[] = [];
    const records = [
      record("/project", "/eligible"),
      record("/project", "/active"),
      record("/project", "/without-resolved-session"),
      record("/project", "/already-retired", "resolved"),
      record("/other-project", "/other"),
    ];
    const layer = makeLayer({
      records,
      resolvedWorkingDirectories: ["/eligible", "/active", "/already-retired", "/other"],
      activeWorkingDirectories: ["/active"],
      discarded,
      cleaned,
      changes,
    });
    return Effect.gen(function* () {
      const plan = yield* managedWorktrees.inspectResolvedForProject("/project");
      assert.deepEqual(plan.workingDirectories, ["/eligible"]);
      const result = yield* managedWorktrees.discardResolvedForProject("/project");
      assert.deepEqual(result.discardedWorkingDirectories, ["/eligible"]);
      assert.deepEqual(result.failures, [
        {
          workingDirectory: "/active",
          kind: "protected",
          message:
            "An active Project Session still uses this checkout. Resolve it before retrying cleanup.",
        },
      ]);
      assert.deepEqual(discarded, []);
      assert.deepEqual(cleaned, ["/eligible"]);
      assert.deepEqual(changes, [
        {
          _tag: "ProjectSessionChanged",
          sessionId: "resolved-0",
          projectPath: "/project",
          workingDirectory: "/eligible",
          resolved: true,
        },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["merge", "pull-request"] as const)(
    "retires unmerged worktrees through the configured command, keeping uncommitted work (%s)",
    (worktreeLanding) => {
      const cleaned: string[] = [];
      const cleanupOptions: Array<Parameters<ManagedWorktreesService["cleanupResolved"]>[1]> = [];
      return Effect.gen(function* () {
        const plan = yield* managedWorktrees.inspectResolvedForProject("/project");
        const kept = {
          workingDirectory: "/dirty",
          kind: "protected",
          message: "Checkout has uncommitted changes",
        };
        assert.deepEqual(plan.workingDirectories, ["/clean"]);
        assert.deepEqual(plan.retained, [kept]);
        const result = yield* managedWorktrees.discardResolvedForProject("/project");
        assert.deepEqual(result.discardedWorkingDirectories, ["/clean"]);
        assert.deepEqual(result.failures, [kept]);
        assert.deepEqual(cleaned, ["/clean"]);
        const lifecycle = { removeCommand: "tree remove {worktreeName}", timeout: "30 seconds" };
        assert.deepEqual(cleanupOptions, [{ lifecycle }, { lifecycle }]);
        yield* managedWorktrees.cleanupResolved("/clean", "/sessions");
        assert.deepEqual(cleaned, ["/clean", "/clean"]);
      }).pipe(
        Effect.provide(
          makeLayer({
            records: [
              record("/project", "/clean", "active"),
              record("/project", "/dirty", "active"),
            ],
            resolvedWorkingDirectories: ["/clean", "/dirty"],
            projectSettings: {
              ...defaultProjectSettings(),
              worktreeRemoveCommand: "tree remove {worktreeName}",
              worktreeCommandTimeoutSeconds: 30,
              worktreeLanding,
            },
            retained: ["/dirty"],
            discarded: [],
            cleaned,
            cleanupOptions,
            changes: [],
          }),
        ),
      );
    },
  );

  it.effect("keeps a worktree while a resolved session of it still works", () => {
    const cleaned: string[] = [];
    return Effect.gen(function* () {
      const result = yield* managedWorktrees.discardResolvedForProject("/project");
      assert.deepEqual(result.discardedWorkingDirectories, ["/idle"]);
      assert.deepEqual(
        result.failures.map(({ workingDirectory, kind }) => [workingDirectory, kind]),
        [
          ["/turn", "protected"],
          ["/background", "protected"],
        ],
      );
      yield* managedWorktrees.cleanupResolved("/turn", "/sessions");
      yield* managedWorktrees.cleanupResolved("/background", "/sessions");
      assert.deepEqual(cleaned, ["/idle"]);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: ["/turn", "/background", "/idle"].map((path) =>
            record("/project", path, "active"),
          ),
          resolvedWorkingDirectories: ["/turn", "/background", "/idle"],
          working: { "/turn": "turn", "/background": "background" },
          discarded: [],
          cleaned,
          changes: [],
        }),
      ),
    );
  });

  it.effect("retries at startup only what resolved sessions left open", () => {
    const cleaned: string[] = [];
    return Effect.gen(function* () {
      yield* managedWorktrees.retryResolved();
      assert.deepEqual(cleaned, ["/unmerged", "/merged"]);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: [
            record("/project", "/unmerged", "active"),
            record("/project", "/dirty", "active"),
            record("/project", "/merged"),
            record("/project", "/never-resolved", "active"),
            record("/project", "/gone", "missing"),
            record("/removed-project", "/orphan", "active"),
          ],
          resolvedWorkingDirectories: ["/unmerged", "/dirty", "/merged", "/gone", "/orphan"],
          retained: ["/dirty"],
          discarded: [],
          cleaned,
          changes: [],
        }),
      ),
    );
  });

  it.effect("does not discard a worktree that gains an active session after discovery", () => {
    const discarded: string[] = [];
    const changes: SessionCatalogChange[] = [];
    return Effect.gen(function* () {
      const result = yield* managedWorktrees.discardResolvedForProject("/project");
      assert.deepEqual(result.discardedWorkingDirectories, []);
      assert.deepEqual(result.failures, [
        {
          workingDirectory: "/worktree",
          kind: "protected",
          message:
            "An active Project Session still uses this checkout. Resolve it before retrying cleanup.",
        },
      ]);
      assert.deepEqual(discarded, []);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: [record("/project", "/worktree")],
          resolvedWorkingDirectories: ["/worktree"],
          activateAfterCatalogChecks: { "/worktree": 1 },
          discarded,
          changes,
        }),
      ),
    );
  });

  it.effect("reports a per-worktree failure and continues safe cleanup", () => {
    const discarded: string[] = [];
    const cleaned: string[] = [];
    const changes: SessionCatalogChange[] = [];
    return Effect.gen(function* () {
      const result = yield* managedWorktrees.discardResolvedForProject("/project");
      assert.deepEqual(result.discardedWorkingDirectories, ["/second"]);
      assert.deepEqual(result.failures, [
        {
          workingDirectory: "/first",
          kind: "protected",
          message: "Stop the running terminal programs before retrying cleanup.",
        },
      ]);
      assert.deepEqual(discarded, []);
      assert.deepEqual(cleaned, ["/second"]);
    }).pipe(
      Effect.provide(
        makeLayer({
          records: [record("/project", "/first"), record("/project", "/second")],
          resolvedWorkingDirectories: ["/first", "/second"],
          runningWorkingDirectories: ["/first"],
          discarded,
          cleaned,
          changes,
        }),
      ),
    );
  });
});
