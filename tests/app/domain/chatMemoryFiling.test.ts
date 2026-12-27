import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import type { StartedWork } from "../../../src/contracts/cake-chats/chat-memory-operations";
import { CAKE_CHAT_TODO_SCOPE } from "../../../src/contracts/projects/project-todos";
import * as filing from "../../../src/domain/cake-chats/chatMemoryFiling";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import {
  answer,
  ask,
  cakeChat,
  chat,
  otherProject,
  project,
  sideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const during = (scope: ChatScope, ...turnIds: string[]): filing.FilingContext => ({
  scope,
  executingTurnIds: () => Effect.succeed(turnIds),
});
const keysOf = Effect.fnUntraced(function* (subjectId: string, sideChatId?: string) {
  const memory = yield* ChatMemoryStorage;
  const page = yield* memory.subjectMessages({
    subjectId,
    limit: 100,
    ...(sideChatId ? { sideChatId } : null),
  });
  return page.messages.map(({ text }) => text);
});
const failure = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("filing messages", () => {
  it.effect("files the current message under a to-do, an existing topic or a new one", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const open = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        const done = yield* todos.create(project, { title: "Old work", description: "" });
        yield* todos.update(project, { id: done.id, expectedRevision: 0, state: "done" });
        yield* ask(chat, "t1", 10, { subject: topicNamed("first") });
        yield* ask(chat, "t2", 20);
        const now = during(chat, "t2");
        expect(yield* filing.setSubject(now, { todoId: open.id })).toMatchObject({
          id: open.id,
          title: "Fix toolbar",
          state: "open",
        });
        expect(yield* keysOf(open.id)).toEqual(["question t2"]);
        expect(yield* filing.setSubject(now, { todoId: done.id })).toMatchObject({ state: "done" });
        const created = yield* filing.setSubject(now, { newTopic: "Icon spacing" });
        expect(created).toMatchObject({ kind: "topic", title: "Icon spacing" });
        expect(yield* filing.setSubject(now, { topicId: "topic-first" })).toMatchObject({
          title: "Topic first",
        });
        expect(yield* keysOf("topic-first")).toEqual(["question t1", "question t2"]);
        // The topic that lost its only message is gone.
        expect(yield* (yield* ChatMemoryStorage).subjects([created.id])).toEqual([]);
      }),
    ),
  );

  it.effect("moves a reply that is already saved, and later ones follow", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("old") });
        yield* answer(chat, "t1", 11, { text: "Let me look", messageId: "e1" });
        const { id } = yield* filing.setSubject(during(chat, "t1"), { newTopic: "New subject" });
        yield* answer(chat, "t1", 12, { text: "Found it", messageId: "e2" });
        expect(yield* keysOf(id)).toEqual(["question t1", "Let me look", "Found it"]);
      }),
    ),
  );

  it.effect("files the newest message of a steered turn", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("old") });
        yield* ask(chat, "t2", 20);
        const { id } = yield* filing.setSubject(during(chat, "t1", "t2"), { newTopic: "Steered" });
        expect(yield* keysOf(id)).toEqual(["question t2"]);
        expect(yield* keysOf("topic-old")).toEqual(["question t1"]);
      }),
    ),
  );

  it.effect("moves earlier messages by turn ID, but only this chat's", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("old") });
        yield* answer(chat, "t1", 11);
        yield* ask(chat, "t2", 20);
        yield* ask(cakeChat, "g1", 30, { subject: topicNamed("global") });
        const context = during(chat, "t2");
        const { id } = yield* filing.setSubject(context, { newTopic: "Moved", turnIds: ["t1"] });
        expect(yield* keysOf(id)).toEqual(["question t1", "answer t1"]);
        expect(yield* keysOf("topic-old")).toEqual(["question t2"]);
        expect(
          yield* failure(
            filing.setSubject(context, { topicId: "topic-old", turnIds: ["t1", "g1"] }),
          ),
        ).toContain("turn ID g1");
        expect(yield* keysOf(id)).toHaveLength(2);
      }),
    ),
  );

  it.effect("files the answer to an automatic input before it is written", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("old") });
        const filed = yield* filing.setSubject(during(chat, "report"), { newTopic: "Checks" });
        expect(filed).toMatchObject({ kind: "topic", title: "Checks" });
        yield* answer(chat, "report", 20);
        expect(yield* keysOf(filed.id)).toHaveLength(1);
        expect(yield* keysOf("topic-old")).toEqual(["question t1"]);
      }),
    ),
  );

  it.effect("finds the to-do that a report is about", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const handleId = "10000000-0000-4000-8000-000000000002";
        const session = yield* todos.create(project, {
          title: "Session work",
          description: "",
          associations: [{ kind: "session", sessionId: "worker-session", title: "Worker" }],
        });
        const worker = yield* todos.create(project, {
          title: "Subagent work",
          description: "",
          associations: [
            { kind: "subagent", parentSessionId: chat.chatId, handleId, title: "Worker" },
          ],
        });
        const update = (sessionId: string) => ({
          id: sessionId,
          text: "Done",
          source: { title: "Worker", href: `cake://session/${sessionId}` },
        });
        const about = (internal: InternalInput) =>
          Effect.map(filing.reportedTodo(chat, { text: "Done", internal }), (target) =>
            target?._tag === "Todo" ? target.id : undefined,
          );
        expect(yield* about({ _tag: "SubagentCompletion", details: { handleId } })).toBe(worker.id);
        expect(yield* about({ _tag: "AgentUpdate", update: update("worker-session") })).toBe(
          session.id,
        );
        expect(yield* about({ _tag: "AgentUpdate", update: update("stranger") })).toBeUndefined();
        // Two subjects at once: the agent decides.
        expect(
          yield* about({
            _tag: "UpdateBatch",
            notices: [],
            updates: [update("worker-session"), update("stranger")],
          }),
        ).toBeUndefined();
        yield* todos.update(project, { id: worker.id, expectedRevision: 0, state: "done" });
        expect(yield* about({ _tag: "SubagentCompletion", details: { handleId } })).toBe(worker.id);
      }),
    ),
  );

  it.effect("explains why it cannot file", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const global = yield* todos.create(CAKE_CHAT_TODO_SCOPE, {
          title: "Global",
          description: "",
        });
        yield* ask(chat, "t1", 10, { subject: topicNamed("old") });
        expect(yield* failure(filing.setSubject(during(chat), { newTopic: "Report" }))).toContain(
          "Nothing is being answered",
        );
        expect(
          yield* failure(
            filing.setSubject(during(chat, "t1"), { newTopic: "Report", turnIds: ["none"] }),
          ),
        ).toContain("turn ID none");
        expect(
          yield* failure(filing.setSubject(during(chat, "t1"), { todoId: global.id })),
        ).toContain("not in this chat's list");
        expect(
          yield* failure(
            filing.setSubject(
              { scope: chat, executingTurnIds: () => Effect.fail(new Error("Runtime closed")) },
              { newTopic: "Report" },
            ),
          ),
        ).toBe("Runtime closed");
      }),
    ),
  );

  it.effect("renames only topics of its own chat", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("own") });
        yield* ask(cakeChat, "g1", 10, { subject: topicNamed("global") });
        const context = during(chat);
        expect(
          yield* filing.renameTopic(context, { topicId: "topic-own", title: "Better" }),
        ).toMatchObject({ id: "topic-own", title: "Better" });
        expect(
          yield* failure(filing.renameTopic(context, { topicId: "topic-global", title: "Mine" })),
        ).toContain("does not belong");
      }),
    ),
  );

  it.effect("turns the current topic into a to-do with everything said about it", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("idea") });
        yield* answer(chat, "t1", 11);
        yield* ask(chat, "t2", 20);
        const context = during(chat, "t2");
        const { todoId, messages } = yield* filing.promoteTopic(context, { title: "Build it" });
        expect(messages).toBe(3);
        expect(yield* keysOf(todoId)).toEqual(["question t1", "answer t1", "question t2"]);
        expect((yield* todos.read(project, todoId)).title).toBe("Build it");
        expect(yield* failure(filing.promoteTopic(context, { title: "Again" }))).toContain(
          "already filed under to-do",
        );
        yield* ask(chat, "t3", 30, { subject: topicNamed("more") });
        expect(yield* filing.promoteTopic(during(chat, "t3"), { todoId })).toEqual({
          todoId,
          messages: 1,
        });
        expect(yield* keysOf(todoId)).toHaveLength(4);
      }),
    ),
  );

  it.effect("keeps a side chat from moving the main chat's messages", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("shared") });
        yield* ask(sideChat, "s1", 20, { subject: { _tag: "Topic", id: "topic-shared" } });
        const context = during(sideChat, "s1");
        expect(yield* failure(filing.promoteTopic(context, { title: "Take over" }))).toContain(
          "side chat",
        );
        const { id } = yield* filing.setSubject(context, { newTopic: "Aside" });
        expect(yield* keysOf(id, sideChat.sideChatId)).toEqual(["question s1"]);
        expect(yield* keysOf("topic-shared")).toEqual(["question t1"]);
        expect(
          yield* failure(filing.setSubject(context, { newTopic: "Theirs", turnIds: ["t1"] })),
        ).toContain("turn ID t1");
      }),
    ),
  );
});

describe("filing the message that started work", () => {
  it.effect("follows the to-do the work belongs to", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        yield* todos.ensureSession(project, "worker", "Tracked by Cake", "");
        const tracked = yield* todos.ofSession("worker");
        if (!tracked) throw new Error("Expected a tracked to-do");
        const works: readonly (StartedWork & { readonly id: string })[] = [
          { command: "todos.create", input: {}, result: { id: todo.id, revision: 0 }, id: todo.id },
          {
            command: "sessions.fork",
            input: { todoId: todo.id },
            result: { sessionId: "fork" },
            id: todo.id,
          },
          {
            command: "sessions.create",
            input: {},
            result: { sessionId: "worker" },
            id: tracked.id,
          },
        ];
        for (const [index, { id, ...work }] of works.entries()) {
          const turnId = `t${index}`;
          yield* ask(chat, turnId, index, { subject: topicNamed("start") });
          expect(yield* filing.fileWork(during(chat, turnId), work)).toEqual({
            id,
            title: id === todo.id ? "Fix toolbar" : "Tracked by Cake",
            isNew: work.input.todoId === undefined,
          });
          expect(yield* keysOf(id)).toContain(`question ${turnId}`);
        }
      }),
    ),
  );

  it.effect("leaves the message alone when the work failed, has no to-do or cannot be filed", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        yield* ask(chat, "t1", 10, { subject: topicNamed("start") });
        const context = during(chat, "t1");
        const input = { todoId: todo.id };
        const failed = { command: "sessions.create", input, result: { ok: false } };
        expect(yield* filing.fileWork(context, failed)).toBeUndefined();
        const unlinked = { command: "sessions.fork", input: {}, result: { sessionId: "fork" } };
        expect(yield* filing.fileWork(context, unlinked)).toBeNull();
        expect(
          yield* filing.fileWork(
            { scope: chat, executingTurnIds: () => Effect.fail(new Error("Runtime closed")) },
            { command: "sessions.fork", input, result: {} },
          ),
        ).toEqual({ id: todo.id, title: "Fix toolbar", isNew: false });
        expect(yield* keysOf("topic-start")).toEqual(["question t1"]);
      }),
    ),
  );

  it.effect("finds the current to-do only where a new session could join it", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        yield* ask(cakeChat, "g1", 10, {
          subject: { _tag: "Todo", id: todo.id, chatId: chat.chatId },
        });
        const context = during(cakeChat, "g1");
        expect(yield* filing.currentTodoFor(context, project)).toMatchObject({ id: todo.id });
        expect(yield* filing.currentTodoFor(context, otherProject)).toBeUndefined();
        yield* todos.update(project, { id: todo.id, expectedRevision: 0, state: "done" });
        expect(yield* filing.currentTodoFor(context, project)).toBeUndefined();
        yield* ask(cakeChat, "g2", 20, { subject: topicNamed("idea") });
        expect(yield* filing.currentTodoFor(during(cakeChat, "g2"), project)).toBeUndefined();
        // Global Cake Chat's own to-dos can have sessions in any project.
        const global = yield* todos.create(CAKE_CHAT_TODO_SCOPE, {
          title: "Everywhere",
          description: "",
        });
        yield* ask(cakeChat, "g3", 30, {
          subject: { _tag: "Todo", id: global.id, chatId: cakeChat.chatId },
        });
        expect(yield* filing.currentTodoFor(during(cakeChat, "g3"), project)).toMatchObject({
          title: "Everywhere",
        });
      }),
    ),
  );
});
