import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { ProjectTodo, emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { evidence, focus } from "../../../src/domain/cake-chats/sharedTodoConversation";
import { CakeChatConfiguration } from "../../../src/services/pi-durable/CakeChatConfiguration";
import { CakeChatDurable } from "../../../src/services/pi-durable/CakeChatDurable";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../src/services/storage/ChatMemoryStorage";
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

it("checks access for every recall of a shared to-do", async () => {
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
    cakeChatSideChatSessionId(1, project),
    cakeChatSideChatSessionId(1),
  ]) {
    expect(await run(evidence(caller, id, "cobalt", false))).toBeUndefined();
  }
  allowed = false;
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads).toHaveLength(beforeDenials);

  allowed = true;
  duplicate = true;
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads).toHaveLength(beforeDenials);

  duplicate = false;
  revokeDuringRead = true;
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads.length).toBeGreaterThan(beforeDenials);
});

it("rejects originals corrected during a recall", async () => {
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
        todoEvidence: (_directory, _sessionId, todo) =>
          fromCatalog((signal) => catalog.todoEvidence(todo, signal)),
        todoCorrectionRevision: (_directory, sessionId) =>
          sessionId === global
            ? fromCatalog((signal) => catalog.todoCorrectionRevision(signal))
            : Effect.succeed(0),
      }),
    );
    {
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
    {
      const read = (todoId: string) =>
        Effect.runPromise(evidence(project, todoId, "cobalt", true).pipe(Effect.provide(layer)));
      const pending = read(id);
      await started.promise;
      await correctOwner(reassigned.id);
      release.resolve();
      expect(await pending).toBeUndefined();
      expect((await read(id))?.evidence).toEqual([]);
      expect((await read(reassigned.id))?.evidence.map(({ excerpt }) => excerpt)).toEqual([secret]);
    }
    expect(original.revision).toBe(1);
  } finally {
    release.resolve();
    await harness.close(BACKGROUND_CONTEXT);
  }
});

it("pages what both chats said about a to-do, and checks access for every page", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-shared-todo-"));
  let allowed = true;
  const state = {
    ...defaultApplicationState(),
    projects: [
      {
        path: scope,
        name: "Owner",
        addedAt: "",
        lastOpenedAt: "",
        todos: {
          ...emptyProjectTodos(),
          items: [
            ProjectTodo.make({
              id,
              title: "Scoped work",
              description: "",
              status: "",
              state: "open",
              revision: 1,
              associations: [],
            }),
          ],
        },
      },
    ],
  };
  const layer = Layer.mergeAll(
    noLinkedSessions,
    makeChatMemoryStorageLive(directory),
    Layer.mock(ApplicationState, {
      snapshot: () => state,
      todoLifecycle: ApplicationState.makeTodoLifecycle(),
    }),
    Layer.mock(ProjectAccess, { isAllowed: () => Effect.sync(() => allowed) }),
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        for (const chatId of [global, project])
          yield* memory.startSource({
            chatId,
            sessionId: `session-${chatId}`,
            integration: "pi",
            startedAt: 0,
            reason: "first",
          });
        yield* memory.save(
          Array.from({ length: 50 }, (_, i) => {
            const chatId = i === 20 || i === 49 ? global : project;
            return {
              key: `m${i}`,
              chatId,
              role: "user" as const,
              text: `message ${i}`,
              createdAt: i,
              turnId: `t${i}`,
              messageId: `e${i}`,
              sourceSessionId: `session-${chatId}`,
              subject: { _tag: "Todo" as const, id, chatId: project },
            };
          }),
        );
        const page = yield* focus(project, scope, id);
        assert.deepEqual(page, yield* focus(global, scope, id));
        assert.deepEqual(
          page.ranges.map(({ id, sessionId, parts }) => [id, sessionId, parts.length]),
          [
            ["m10", project, 10],
            ["m20", global, 1],
            ["m21", project, 28],
            ["m49", global, 1],
          ],
        );
        assert(page.before);
        const earlier = yield* focus(global, scope, id, page.before);
        assert.equal(earlier.ranges.flatMap(({ parts }) => parts).length, 10);
        assert.equal(earlier.before, null);
        for (const [caller, project] of [
          [otherProject, scope],
          [cakeChatSideChatSessionId(1), scope],
          [global, other],
        ] as const)
          assert.match(String(yield* Effect.flip(focus(caller, project, id))), /not available/);
        allowed = false;
        assert.match(
          String(yield* Effect.flip(focus(global, scope, id, page.before))),
          /not available/,
        );
      }).pipe(Effect.provide(layer)),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
