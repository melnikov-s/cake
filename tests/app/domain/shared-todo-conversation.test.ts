import { Effect, Layer } from "effect";
import { expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, MemoryStorage, UserEntry, createRegistry } from "@earendil-works/pi-durable";
import { createDurableChatCatalog } from "../../../src/services/pi-durable/durable-chat-catalog";
import { TaskAttributionDoc } from "../../../src/services/pi-durable/durable-task-attribution";
import { taskAttributionOperations } from "../../../src/services/pi-durable/durable-task-attribution-operations";
import { DurableChatError } from "../../../src/services/pi-durable/durable-chat-data";
import { durableModels } from "../../fixtures/durable-chat";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID as global,
  SESSION_ASSISTANT_ID as companion,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { ProjectTodo, emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { evidence, focus } from "../../../src/domain/cake-chats/sharedTodoConversation";
import { CakeChatConfiguration } from "../../../src/services/pi-durable/CakeChatConfiguration";
import { CakeChatDurable } from "../../../src/services/pi-durable/CakeChatDurable";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionArchiveStorage } from "../../../src/services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../../src/services/storage/SubagentStorage";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";

const scope = "/fixture/owner";
const other = "/fixture/unrelated";
const project = projectChatSessionId(scope);
const otherProject = projectChatSessionId(other);
const id = "00000000-0000-4000-8000-000000000009";
const config = {
  agentDirectory: "/fixture/pi",
  location: { workingDirectory: "/fixture", sessionDirectory: "/fixture/global-chat" },
};

// These fixtures have no linked Project Sessions. Any attempt to resolve them fails loudly.
const noLinkedSessions = Layer.mergeAll(
  Layer.mock(ManagedWorktrees, {}),
  Layer.succeed(ProjectSessionConfiguration, {
    agentDirectory: config.agentDirectory,
    sessionDirectory: "/fixture/sessions",
    resolvedSessionDirectory: "/fixture/resolved",
  }),
  Layer.mock(SessionArchiveStorage, {}),
  Layer.mock(SessionFamilyStorage, {}),
  Layer.mock(SubagentStorage, {
    history: {
      list: () => Effect.die("Unexpected worker read"),
      get: () => Effect.die("Unexpected worker read"),
      update: () => Effect.die("Unexpected worker write"),
      remove: () => Effect.die("Unexpected worker write"),
    },
  }),
  Layer.mock(TaskInputStorage, {}),
);

type SharedTodoTestServices =
  | ApplicationState
  | ProjectAccess
  | CakeChatDurable
  | CakeChatConfiguration
  | Layer.Success<typeof noLinkedSessions>;

it("pages the same interleaved ranges in both chats and checks access for every page and recall", async () => {
  let allowed = true;
  let revokeDuringRead = false;
  let duplicate = false;
  const reads: string[] = [];
  const owned: ProjectTodo = {
    id,
    title: "Scoped work",
    description: "",
    status: "",
    state: "open",
    revision: 0,
    associations: [],
  };
  const state = {
    ...defaultApplicationState(),
    projects: [scope, other].map((path) => ({
      path,
      name: path,
      addedAt: "",
      lastOpenedAt: "",
      todos: { ...emptyProjectTodos(), items: path === scope ? [owned] : [] },
    })),
  };
  const run = <A, E>(operation: Effect.Effect<A, E, SharedTodoTestServices>) =>
    Effect.runPromise(
      operation.pipe(
        Effect.provide(
          Layer.mergeAll(
            noLinkedSessions,
            Layer.mock(ApplicationState, {
              snapshot: () =>
                duplicate
                  ? { ...state, cakeChatTodos: { ...emptyProjectTodos(), items: [owned] } }
                  : state,
              todoLifecycle: ApplicationState.makeTodoLifecycle(),
            }),
            Layer.mock(ProjectAccess, {
              isAllowed: (path) => Effect.succeed(path !== scope || allowed),
            }),
            Layer.succeed(CakeChatConfiguration, config),
            Layer.mock(CakeChatDurable, {
              todoRanges: (_directory, sessionId, _todo, before, limit) =>
                Effect.sync(() => {
                  reads.push(sessionId);
                  if (revokeDuringRead) allowed = false;
                  const items = Array.from({ length: 10 }, (_, i) => ({
                    position: {
                      timestamp: i * 2 + (sessionId === global ? 0 : 1),
                      sessionId,
                      entryId: i + 1,
                    },
                    parts: [],
                  }))
                    .filter(
                      ({ position }) =>
                        before === undefined || position.timestamp < before.timestamp,
                    )
                    .reverse()
                    .slice(0, limit);
                  return { items, correctionRevision: 0 };
                }),
              todoEvidence: (_directory, sessionId) =>
                Effect.sync(() => {
                  reads.push(sessionId);
                  if (revokeDuringRead) allowed = false;
                  return {
                    correctionRevision: 0,
                    items: [
                      {
                        position: {
                          sessionId,
                          timestamp: sessionId === global ? 1 : 2,
                          entryId: 1,
                        },
                        ref: `exact:${sessionId}`,
                        role: "user",
                        text: "Work log correction: cobalt",
                      },
                    ],
                  };
                }),
              todoCorrectionRevision: () => Effect.succeed(0),
            }),
          ),
        ),
      ),
    );
  const first = await run(focus(project, scope, id, config));
  expect(first).toEqual(await run(focus(global, scope, id, config)));
  expect(first.ranges.map((range) => range.position.timestamp)).toEqual([
    8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  ]);
  const earlier = await run(focus(global, scope, id, config, first.before!));
  expect(earlier.ranges.map((range) => range.position.timestamp)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(earlier.before).toBeNull();
  expect(
    (await run(evidence(global, id, "cobalt", true)))?.evidence.map((item) => item.source),
  ).toEqual(["Project Chat"]);
  expect(
    (await run(evidence(project, id, "cobalt", true)))?.evidence.map((item) => item.source),
  ).toEqual(["Cake Chat"]);
  expect(
    (await run(evidence(project, id, "cobalt", false)))?.evidence.map((item) => item.source),
  ).toEqual(["Project Chat", "Cake Chat"]);
  expect(new Set(reads)).toEqual(new Set([global, project]));
  const beforeDenials = reads.length;
  for (const caller of [
    otherProject,
    companion,
    cakeChatSideChatSessionId(1, project),
    cakeChatSideChatSessionId(1),
  ]) {
    await expect(run(focus(caller, scope, id, config))).rejects.toThrow(/not available/);
    expect(await run(evidence(caller, id, "cobalt", false))).toBeUndefined();
  }
  await expect(run(focus(global, other, id, config))).rejects.toThrow(/not available/);
  allowed = false;
  await expect(run(focus(global, scope, id, config, first.before!))).rejects.toThrow(
    /not available/,
  );
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads).toHaveLength(beforeDenials);

  allowed = true;
  duplicate = true;
  await expect(run(focus(project, scope, id, config))).rejects.toThrow(/not available/);
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads).toHaveLength(beforeDenials);

  duplicate = false;
  revokeDuringRead = true;
  await expect(run(focus(project, scope, id, config))).rejects.toThrow(/not available/);
  expect(reads.length).toBeGreaterThan(beforeDenials);
  allowed = true;
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
});

it.each(["Focus removal", "evidence reassignment"] as const)(
  "rejects originals corrected during shared reads (%s)",
  async (scenario) => {
    const storage = new MemoryStorage();
    const harness = await Harness.open(
      storage,
      { models: durableModels().models, registry: createRegistry() },
      BACKGROUND_CONTEXT,
    );
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const secret = "Cobalt private correction";
    const makeTodo = (todoId: string): ProjectTodo => ({
      id: todoId,
      title: "Scoped work",
      description: "",
      status: "",
      state: "open",
      revision: 1,
      associations: [],
    });
    const original = makeTodo(id);
    const reassigned = makeTodo("00000000-0000-4000-8000-000000000010");
    const state = {
      ...defaultApplicationState(),
      projects: [
        {
          path: scope,
          name: "Owner",
          addedAt: "",
          lastOpenedAt: "",
          todos: { ...emptyProjectTodos(), items: [original, reassigned] },
        },
      ],
    };
    try {
      const root = await harness.root(BACKGROUND_CONTEXT);
      const entryId = await root.commit(async (tx) => {
        const entry = await tx.appendEntry(UserEntry, root.id, {
          model: [{ role: "user", content: secret, timestamp: 1 }],
        });
        (await tx.doc(TaskAttributionDoc, root.id)).inputs[String(entry.id)] = {
          pending: false,
          todoId: id,
        };
        return String(entry.id);
      }, BACKGROUND_CONTEXT);
      const [correct] = taskAttributionOperations({
        conversation: () => root,
        todos: () => [original, reassigned],
      });
      if (!correct) throw new Error("Missing correction operation");
      const catalog = createDurableChatCatalog(
        config.location.sessionDirectory,
        harness,
        storage,
        global,
      );
      const fromCatalog = <A>(read: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({
          try: read,
          catch: (cause) => new DurableChatError({ operation: "fixture", message: String(cause) }),
        });
      const layer = Layer.mergeAll(
        noLinkedSessions,
        Layer.mock(ApplicationState, {
          snapshot: () => state,
          todoLifecycle: ApplicationState.makeTodoLifecycle(),
        }),
        Layer.mock(ProjectAccess, { isAllowed: () => Effect.succeed(true) }),
        Layer.succeed(CakeChatConfiguration, config),
        Layer.mock(CakeChatDurable, {
          todoRanges: (_directory, sessionId, todo, before, limit) =>
            fromCatalog(async (signal) => {
              if (sessionId === global) {
                const read = await catalog.todoRanges(todo, signal, before, limit);
                started.resolve();
                return read;
              }
              // Stall the second root after the first has already found the secret.
              await release.promise;
              return { items: [], correctionRevision: 0 };
            }),
          todoEvidence: (_directory, _sessionId, todo) =>
            fromCatalog((signal) => catalog.todoEvidence(todo, signal)),
          todoCorrectionRevision: (_directory, sessionId) =>
            sessionId === global
              ? fromCatalog((signal) => catalog.todoCorrectionRevision(signal))
              : Effect.succeed(0),
        }),
      );
      if (scenario === "evidence reassignment") {
        const scan = storage.scanEntries.bind(storage);
        vi.spyOn(storage, "scanEntries").mockImplementationOnce(async (...args) => {
          started.resolve();
          await release.promise;
          return scan(...args);
        });
      }
      const correctOwner = (todoId: string | null) =>
        correct.execute(
          { entryId, todoId },
          {
            signal: new AbortController().signal,
            toolCallId: "correction",
            runtime: { sessionId: global },
          },
        );
      if (scenario === "Focus removal") {
        const read = () =>
          Effect.runPromise(focus(project, scope, id, config).pipe(Effect.provide(layer)));
        const rejected = expect(read()).rejects.toThrow(/not available/);
        await started.promise;
        await correctOwner(null);
        release.resolve();
        await rejected;
        expect((await read()).ranges).toEqual([]);
      } else {
        const read = (todoId: string) =>
          Effect.runPromise(evidence(project, todoId, "cobalt", true).pipe(Effect.provide(layer)));
        const pending = read(id);
        await started.promise;
        await correctOwner(reassigned.id);
        release.resolve();
        expect(await pending).toBeUndefined();
        expect((await read(id))?.evidence).toEqual([]);
        expect((await read(reassigned.id))?.evidence.map(({ excerpt }) => excerpt)).toEqual([
          secret,
        ]);
      }
      expect(original.revision).toBe(1);
    } finally {
      release.resolve();
      await harness.close(BACKGROUND_CONTEXT);
    }
  },
);
