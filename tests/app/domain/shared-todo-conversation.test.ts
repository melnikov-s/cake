import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Stream } from "effect";
import { it } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID as global,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { ProjectTodo, emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import {
  projectChatSessionId,
  projectLocation,
} from "../../../src/domain/cake-chats/cakeChatLocations";
import { subjectDialogue } from "../../../src/domain/project-sessions/subjectSessions";
import { focus, observeDiscussed } from "../../../src/domain/cake-chats/sharedTodoConversation";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { DurableChatImports } from "../../../src/services/cake-chats/DurableChatImports";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../src/services/storage/ChatMemoryStorage";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionArchiveStorage } from "../../../src/services/storage/SessionArchiveStorage";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../../src/services/storage/SubagentStorage";
import { user, writeDurableChat } from "../../helpers/durableChatDatabase";

const scope = "/fixture/owner";
const other = "/fixture/unrelated";
const project = projectChatSessionId(scope);
const otherProject = projectChatSessionId(other);
const id = "00000000-0000-4000-8000-000000000009";

// These fixtures have no linked Project Sessions. Any attempt to resolve them fails loudly.
const noLinkedSessions = Layer.mergeAll(
  Layer.mock(ManagedWorktrees, {}),
  Layer.succeed(ProjectSessionConfiguration, {
    agentDirectory: "/fixture/pi",
    sessionDirectory: "/fixture/sessions",
    resolvedSessionDirectory: "/fixture/resolved",
  }),
  Layer.mock(SessionArchiveStorage, {}),
  Layer.mock(SessionFamilyStorage, {
    state: () => Effect.succeed({ families: [], turns: [], spawnedSessions: [] }),
  }),
  Layer.mock(SubagentStorage, {
    history: {
      list: () => Effect.die("Unexpected worker read"),
      get: () => Effect.die("Unexpected worker read"),
      update: () => Effect.die("Unexpected worker write"),
      remove: () => Effect.die("Unexpected worker write"),
    },
  }),
);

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
  const location = {
    workingDirectory: directory,
    sessionDirectory: join(directory, "global-chat"),
  };
  const layer = Layer.mergeAll(
    noLinkedSessions,
    DurableChatImports.layer,
    Layer.succeed(CakeChatConfiguration, { agentDirectory: "/fixture/pi", location }),
    Layer.mock(SessionBindingStorage, {}),
    makeChatMemoryStorageLive(directory),
    Layer.mock(ApplicationState, {
      snapshot: () => state,
      todoLifecycle: ApplicationState.makeTodoLifecycle(),
    }),
    Layer.mock(ProjectAccess, { isAllowed: () => Effect.sync(() => allowed) }),
  );
  try {
    // The oldest dialogue is still in both chats' databases from Pi Durable.
    for (const [place, text] of [
      [projectLocation(location, scope), "old project words"],
      [location, "old global words"],
    ] as const)
      await writeDurableChat(place.sessionDirectory, { 7: user(text, 0) }, [
        ["base", { inputs: { 7: { todoId: id } } }],
      ]);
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
        // The to-do was only discussed before Cake had chat memory, and nobody opened that chat.
        const discussed = yield* Stream.unwrap(observeDiscussed()).pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        assert.deepEqual([...discussed], [{ _tag: "Snapshot", ids: [id] }]);
        yield* memory.save(
          Array.from({ length: 50 }, (_, i) => {
            const chatId = i === 20 || i === 49 ? global : project;
            return {
              key: `m${i}`,
              chatId,
              role: "user" as const,
              text: `message ${i}`,
              createdAt: i + 1,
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
        assert.equal(earlier.ranges.flatMap(({ parts }) => parts).length, 12);
        for (const text of ["old project words", "old global words"])
          assert.ok(JSON.stringify(earlier.ranges).includes(text));
        assert.equal(earlier.before, null);
        for (const [caller, project] of [
          [otherProject, scope],
          [cakeChatSideChatSessionId(1), scope],
          [global, other],
        ] as const)
          assert.match(String(yield* Effect.flip(focus(caller, project, id))), /not available/);
        const visit = yield* subjectDialogue(
          scope,
          { chatId: project, subjectId: id, mode: "continue" },
          ["live"],
        );
        const history = yield* visit(800);
        assert.match(history, /message 48"\nuser: "message 49"/);
        assert.ok(!history.includes('message 0"'));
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
