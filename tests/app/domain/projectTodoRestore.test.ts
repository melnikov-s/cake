import { DatabaseSync } from "node:sqlite";
import { NodeFileSystem } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, PlatformError, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  type ProjectTodo,
} from "../../../src/contracts/projects/project-todos";
import * as discussions from "../../../src/domain/discussion-sessions/discussionSessions";
import * as sessions from "../../../src/domain/project-sessions/projectSessionLifecycle";
import * as controls from "../../../src/domain/projects/projectTodoAssociations";
import {
  completeLinked,
  recordLifecycle,
} from "../../../src/domain/projects/projectTodoResolution";
import * as snoozes from "../../../src/domain/projects/projectTodoSnoozes";
import * as todos from "../../../src/domain/projects/projectTodos";
import {
  DiscussionSessionEnvironment,
  type DiscussionSessionRecord,
} from "../../../src/services/discussion-sessions/DiscussionSessionEnvironment";
import { CakeChatConfiguration } from "../../../src/services/pi-durable/CakeChatConfiguration";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { makeApplicationStorageLive } from "../../../src/services/storage/ApplicationStorage";
import { TODO_ARCHIVE_NAME } from "../../../src/services/storage/TodoArchive";
import { SessionArchiveStorage } from "../../../src/services/storage/SessionArchiveStorage";
import { sessionDirectoryPath } from "../../../src/services/storage/session-files";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { Terminal } from "../../../src/services/terminal/Terminal";
import { makeSubagentStorageTestLayer } from "../helpers/subagentStorageFixture";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";

const project = "/project";
const global = CAKE_CHAT_TODO_SCOPE;
const sidecar = cakeChatSideChatSessionId(7);
const root = "parent";
const child = "child";
const session = "session";
const now = "2026-01-01T00:00:00Z";
const work = (n: number, id?: string, by: "sessions" | "user" = "sessions"): ProjectTodo => ({
  id: `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  title: `Work ${n}`,
  description: "",
  status: "",
  revision: 1,
  state: id ? "done" : "open",
  ...(id ? { completion: { by, revision: 1 } } : null),
  associations: id ? [{ kind: "session", sessionId: id, title: "Work" }] : [],
});
const active = (count: number) => Array.from({ length: count }, (_, i) => work(i + 1000));

// Real restart boundary for application.json and SQLite. The external session
// authorities outlive each instance of ApplicationState, as in the backend.
const fixture = Effect.fn("Restore.fixture")(function* (
  items: readonly ProjectTodo[],
  cake: readonly ProjectTodo[] = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cake-todo-restore-" });
  const file = `${dir}/application.json`;
  const initial = {
    ...defaultApplicationState(),
    projects: [
      {
        path: project,
        name: "Project",
        addedAt: now,
        lastOpenedAt: now,
        todos: { ...emptyProjectTodos(), items },
      },
    ],
    cakeChatTodos: { ...emptyProjectTodos(), items: cake },
  };
  yield* fs.writeFileString(file, JSON.stringify({ version: 11, data: initial }));
  const faults = { failRename: false, failSync: false, afterTransition: false, writes: 0 };
  const archive = makeApplicationStorageLive(dir, `${dir}/prompts`).pipe(
    Layer.provide(
      Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        open: (target, options) =>
          target === file && options?.flag === "r+" && faults.failSync
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "RestoreTest",
                  method: "sync",
                }),
              )
            : fs.open(target, options),
        rename: (source, target) =>
          Effect.gen(function* () {
            if (target === file) {
              if (faults.failRename)
                return yield* PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "RestoreTest",
                  method: "rename",
                });
              faults.writes++;
            }
            yield* fs.rename(source, target);
          }),
      }),
    ),
    Layer.provide(Path.layer),
  );
  const app = ApplicationState.layer.pipe(Layer.provide(archive));
  const resolved = new Set([session, root]);
  const present = new Set([session, root, child]);
  const family = {
    familyId: "family",
    parentSessionId: root,
    workingDirectory: project,
    projectPath: project,
    createdAt: now,
    children: [
      {
        sessionId: child,
        parentSessionId: root,
        workingDirectory: project,
        requestId: "child",
        createdAt: now,
      },
    ],
  };
  const directory = sessionDirectoryPath({ workingDirectory: project, root: "/sessions" });
  let discussion: DiscussionSessionRecord = {
    parentSessionId: CAKE_CHAT_SESSION_ID,
    sidecarSessionId: sidecar,
    id: "thread",
    workingDirectory: project,
    anchor: {
      path: "a",
      view: "file",
      start: { diffLine: 1, newLine: 1 },
      end: { diffLine: 1, newLine: 1 },
      selectedText: "a",
      contextBefore: "",
      contextAfter: "",
      diff: "+a",
    },
    updatedAt: now,
    createdAt: now,
    pendingParts: [],
    status: "resolved",
  };
  const services = Layer.mergeAll(
    app,
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
    Layer.mock(Terminal, {}),
    fakeManagedWorktrees(),
    fakeSessionFamilyStorage({
      state: () => Effect.succeed({ families: [family], turns: [], spawnedSessions: [] }),
      familyForMember: (id) => Effect.succeed(id === root || id === child ? family : undefined),
    }),
    fakeCakeSessionRuntimes({ sessionIds: () => Stream.fromIterable([...present]) }),
    fakeSessionArchiveStorage({
      resolvedProjectEntry: () => Effect.succeed(undefined),
      locate: (id) =>
        Effect.succeed(resolved.has(id) ? ("resolved" as const) : ("active" as const)),
      resolutionSnapshot: () =>
        Effect.sync(() => ({ version: 1 as const, directories: { [directory]: [...resolved] } })),
      restoreProject: (id) =>
        Effect.sync(() => {
          if (resolved.delete(id)) faults.failRename = faults.afterTransition;
          return undefined;
        }),
    }),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved",
    }),
    Layer.mock(SessionCatalogChanges, { publish: () => Effect.void }),
    Layer.succeed(CakeChatConfiguration, {
      agentDirectory: "/agent",
      location: { workingDirectory: project, sessionDirectory: "/sessions" },
    }),
    Layer.mock(DiscussionSessionEnvironment, {
      get: () => Effect.succeed(discussion),
      list: () => Effect.succeed([discussion]),
      setResolved: (record, done) =>
        Effect.sync(() => {
          faults.failRename = faults.afterTransition;
          discussion = { ...record, status: done ? "resolved" : "open" };
          return discussion;
        }),
    }),
  );
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      yield* (yield* ApplicationState).initialize();
      return yield* effect;
    }).pipe(Effect.provide(services, { local: true }));
  return {
    run,
    resolved,
    present,
    faults,
    status: () => discussion.status,
    database: `${dir}/${TODO_ARCHIVE_NAME}`,
  };
});

it.effect("two failed migration renames do not multiply the 965 archived rows or links", () =>
  Effect.gen(function* () {
    const f = yield* fixture([
      ...active(35),
      ...Array.from({ length: 965 }, (_, i) => work(i, work(i).id)),
    ]);
    f.faults.failRename = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((yield* f.run(Effect.void).pipe(Effect.flip))._tag).toBe("ApplicationWriteError");
    }
    f.faults.failRename = false;
    expect((yield* f.run(todos.list(project))).items).toHaveLength(35);
    const db = new DatabaseSync(f.database, { readOnly: true });
    try {
      expect(db.prepare("SELECT COUNT(*) AS n FROM items").get()?.n).toBe(965);
      expect(db.prepare("SELECT COUNT(*) AS n FROM links").get()?.n).toBe(2895);
    } finally {
      db.close();
    }
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "unconfirmed restore intent blocks the authority change and a restart clears the unused marker",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture([work(0, session)]);
      yield* f.run(
        Effect.gen(function* () {
          f.faults.failSync = true;
          yield* sessions
            .restore({ sessionId: session, workingDirectory: project })
            .pipe(Effect.flip);
          expect(f.resolved.has(session)).toBe(true);
          expect((yield* todos.list(project)).pendingReopens).toEqual([work(0).id]);
        }),
      );
      f.faults.failSync = false;
      yield* f.run(
        Effect.gen(function* () {
          yield* snoozes.initialize();
          expect((yield* todos.list(project)).pendingReopens).toBeUndefined();
          expect((yield* todos.read(project, work(0).id)).state).toBe("done");
        }),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect.each([session, root])(
  "recovers %s restore after the notification rename fails, including global family descendants",
  (id) =>
    Effect.gen(function* () {
      const f = yield* fixture(
        [
          ...active(35),
          work(0, id),
          ...Array.from({ length: 964 }, (_, i) => work(i + 1, `older-${i}`)),
        ],
        [work(0, child), work(1, id, "user")],
      );
      f.faults.afterTransition = true;
      const failure = yield* f
        .run(sessions.restore({ sessionId: id, workingDirectory: project }))
        .pipe(Effect.flip);
      expect(failure.message).toContain("rename");
      expect(f.resolved.has(id)).toBe(false);
      f.faults.failRename = false;
      yield* f.run(
        Effect.gen(function* () {
          expect((yield* controls.list(project, {})).total).toBe(36);
          expect((yield* controls.list(project, {})).total).toBe(36);
          expect((yield* controls.list(global, {})).total).toBe(id === root ? 1 : 0);
          expect((yield* todos.read(global, work(1).id)).completion?.by).toBe("user");
        }),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "restores a Side Chat owner after a failed post-transition write with zero open items",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture([], [work(0, sidecar), work(1, sidecar, "user")]);
      f.faults.afterTransition = true;
      yield* f
        .run(
          discussions.setResolved(
            {
              workingDirectory: project,
              parentSessionId: CAKE_CHAT_SESSION_ID,
              threadId: "thread",
            },
            false,
          ),
        )
        .pipe(Effect.flip);
      expect(f.status()).toBe("open");
      f.faults.failRename = false;
      yield* f.run(
        Effect.gen(function* () {
          yield* snoozes.initialize();
          expect((yield* todos.list(global)).items.map((item) => item.id)).toEqual([work(0).id]);
        }),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "unknown roster retains restore intent without spinning writes and retries after startup",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture([work(0, session)]);
      f.resolved.delete(session);
      f.present.delete(session);
      yield* f.run(
        Effect.gen(function* () {
          yield* recordLifecycle(project, session, false);
          const before = f.faults.writes;
          yield* completeLinked(project);
          expect((yield* todos.list(project)).pendingReopens).toEqual([work(0).id]);
          expect(f.faults.writes).toBe(before);
        }),
      );
      f.present.add(session);
      yield* f.run(
        Effect.gen(function* () {
          yield* snoozes.initialize();
          expect((yield* todos.list(project)).items.map((item) => item.id)).toEqual([work(0).id]);
        }),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("manual closure at capacity releases a restore slot without a list request", () =>
  Effect.gen(function* () {
    const f = yield* fixture([work(0, session), ...active(1000)]);
    f.resolved.delete(session);
    yield* f.run(
      Effect.gen(function* () {
        yield* recordLifecycle(project, session, false);
        yield* snoozes.initialize();
        const before = f.faults.writes;
        yield* TestClock.adjust("2 seconds");
        expect(f.faults.writes).toBe(before);
        yield* todos.mutateUser(project, {
          _tag: "SetState",
          id: work(1000).id,
          expectedRevision: 1,
          state: "done",
        });
        yield* TestClock.adjust("2 seconds");
        // Advancing the test clock wakes the backend pass; its real filesystem
        // rename can still be in flight. Wait for publication, not another repair.
        yield* (yield* ApplicationState).changes().pipe(
          Stream.filter(({ state }) => !state.projects[0]?.todos?.pendingReopens),
          Stream.runHead,
        );
        const value = yield* todos.list(project);
        expect(value.items).toHaveLength(1000);
        expect(value.items.some((item) => item.id === work(0).id)).toBe(true);
        expect(value.pendingReopens).toBeUndefined();
      }),
    );
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("a stale resolved snapshot cannot archive an open task across a concurrent restore", () =>
  Effect.gen(function* () {
    const f = yield* fixture([{ ...work(0), associations: work(0, session).associations }]);
    yield* f.run(
      Effect.gen(function* () {
        const archive = yield* SessionArchiveStorage;
        const joined = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const racing = yield* completeLinked(project).pipe(
          Effect.provideService(SessionArchiveStorage, {
            ...archive,
            resolutionSnapshot: () =>
              archive.resolutionSnapshot().pipe(
                Effect.tap(() => Deferred.succeed(joined, undefined)),
                Effect.tap(() => Deferred.await(release)),
              ),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(joined);
        yield* sessions.restore({ sessionId: session, workingDirectory: project });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(racing);
      }),
    );
    yield* f.run(
      Effect.gen(function* () {
        expect((yield* todos.list(project)).items).toMatchObject([{ id: work(0).id, revision: 1 }]);
      }),
    );
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("a crowded historical result target does not hide another target's only match", () =>
  Effect.gen(function* () {
    const f = yield* fixture([
      ...Array.from({ length: 100 }, (_, i) => work(i, sidecar)),
      work(100, session),
    ]);
    const result = yield* f.run(
      todos.related(project, [`session:${sidecar}`, `session:${session}`]),
    );
    expect(result.length).toBeLessThanOrEqual(100);
    expect(result.map((item) => item.id)).toContain(work(100).id);
    expect(result.map((item) => item.id)).toContain(work(0).id);
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);
