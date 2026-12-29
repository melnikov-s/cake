import assert from "node:assert/strict";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import type { ChatMessage } from "../../../src/contracts/cake-chats/chat-memory";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import type {
  SentWork,
  StartedWork,
} from "../../../src/contracts/cake-chats/chat-memory-operations";
import { CAKE_CHAT_TODO_SCOPE } from "../../../src/contracts/projects/project-todos";
import { mergeReview } from "../../../src/contracts/worktrees/completion-review";
import { subagentLink } from "../../../src/contracts/subagents/subagent-reference";
import { subagentCompletionInput } from "../../../src/contracts/subagents/subagent-report";
import { rememberReceived, rememberSent } from "../../../src/domain/cake-chats/chatAgentMessages";
import * as filing from "../../../src/domain/cake-chats/chatMemoryFiling";
import { savedRows, timeline, withQuietStart } from "../../../src/domain/cake-chats/chatTranscript";
import { workerCapture } from "../../../src/domain/project-sessions/sessionMemory";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import { researchOrigin } from "../../fixtures/subagent-report";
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
import { SessionRuntimeError } from "../../../src/services/integrations/CakeSessionRuntimes";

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

const runtimeClosed = new SessionRuntimeError({
  operation: "executing-turns",
  message: "Runtime closed",
});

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
              { scope: chat, executingTurnIds: () => Effect.fail(runtimeClosed) },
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
            { scope: chat, executingTurnIds: () => Effect.fail(runtimeClosed) },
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

describe("showing a background result", () => {
  const worker = (sessionId: string) => ({
    description: "",
    associations: [{ kind: "session" as const, sessionId, title: "Worker" }],
  });
  /** A worker's report starts a turn of its own, which Cake files under the worker's to-do. */
  const report = Effect.fnUntraced(function* (turnId: string, at: number, sessionId: string) {
    const input = {
      turnId,
      text: "Done",
      internal: {
        _tag: "AgentUpdate" as const,
        update: {
          id: turnId,
          text: "Done",
          source: { title: "Worker", href: `cake://session/${sessionId}` },
        },
      },
    };
    const subject = yield* filing.reportedTodo(chat, input);
    if (subject) yield* (yield* ChatMemoryStorage).placeTurn(chat, { id: turnId, at }, subject);
    yield* rememberReceived(chat, "session", input, at);
  });
  const twoSubjects = Effect.gen(function* () {
    const attachments = yield* todos.create(project, {
      title: "Duplicate attachments",
      ...worker("attachments-worker"),
    });
    const timing = yield* todos.create(project, {
      title: "Slow startup",
      ...worker("timing-worker"),
    });
    const about = (id: string) => ({
      subject: { _tag: "Todo" as const, id, chatId: chat.chatId },
    });
    return { attachments: attachments.id, timing: timing.id, about };
  });
  /** The chat as it is restored after its session is gone. */
  const restored = Effect.gen(function* () {
    const memory = yield* ChatMemoryStorage;
    const messages: readonly ChatMessage[] = yield* memory.sourceMessages("session");
    return savedRows(messages, yield* memory.backgroundTurns(chat.chatId)).flatMap((row) =>
      row.kind === "text" && !row.quietTurn ? [row.text] : [],
    );
  });

  it.effect("shows the result of the to-do under discussion, and only from the call on", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, about } = yield* twoSubjects;
        yield* TestClock.setTime(30);
        yield* ask(chat, "t1", 10, about(attachments));
        yield* answer(chat, "t1", 11);
        yield* report("r1", 20, "attachments-worker");
        yield* answer(chat, "r1", 21, { text: "Checking the report", messageId: "e1" });
        // Cake flagged the finished work by itself. An inline result needs no such item.
        const plan = todos.planDelegatedReviews((yield* ApplicationState).snapshot())({
          sessionId: "attachments-worker",
          id: "delegated-completion:r1",
          reason: mergeReview.disabled,
          settledAt: null,
        });
        assert.ok(plan);
        yield* todos.reviewDelegatedResult(plan, Effect.succeed("review"));
        expect((yield* todos.read(project, attachments)).needsAttention).toBe(true);
        yield* filing.showResult(during(chat, "r1"), attachments);
        expect((yield* todos.read(project, attachments)).needsAttention).toBe(false);
        expect(
          yield* (yield* ChatMemoryStorage).wasShown("cake://session/attachments-worker", 20),
        ).toBe(true);
        expect(
          yield* (yield* ChatMemoryStorage).wasShown("cake://session/attachments-worker", 21),
        ).toBe(false);
        yield* answer(chat, "r1", 31, { text: "Two uploads share a key", messageId: "e2" });
        // Routine work on the same to-do stays quiet.
        yield* report("r2", 40, "attachments-worker");
        yield* answer(chat, "r2", 41, { text: "Review has started", messageId: "e3" });
        expect(yield* restored).toEqual(["question t1", "answer t1", "Two uploads share a key"]);
      }),
    ),
  );

  it.effect("keeps the result of another to-do out of the chat, and retrievable", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, timing, about } = yield* twoSubjects;
        // The user asked for the timing result, then went on to attachments.
        yield* ask(chat, "t1", 10, about(timing));
        yield* answer(chat, "t1", 11);
        yield* ask(chat, "t2", 20, about(attachments));
        yield* answer(chat, "t2", 21);
        yield* report("r1", 30, "timing-worker");
        const now = during(chat, "r1");
        expect(yield* failure(filing.showResult(now, timing))).toContain("needsAttention");
        // Naming the current to-do does not help, nor does filing the turn under it.
        expect(yield* failure(filing.showResult(now, attachments))).toContain("needsAttention");
        yield* filing.setSubject(now, { todoId: attachments });
        expect(yield* failure(filing.showResult(now, attachments))).toContain("needsAttention");
        yield* filing.setSubject(now, { todoId: timing });
        yield* answer(chat, "r1", 31, { text: "Startup waits for the font" });
        const memory = yield* ChatMemoryStorage;
        expect((yield* memory.currentSubject(chat))?.id).toBe(attachments);
        const chatRows = ["question t1", "answer t1", "question t2", "answer t2"];
        expect(yield* restored).toEqual(chatRows);
        expect(yield* keysOf(timing)).toContain("Startup waits for the font");

        // Asking for it gives an ordinary answer.
        yield* ask(chat, "t3", 40, about(timing));
        yield* filing.showResult(during(chat, "t3"), timing);
        yield* answer(chat, "t3", 41, { text: "The font blocks startup" });
        expect(yield* restored).toEqual([...chatRows, "question t3", "The font blocks startup"]);
      }),
    ),
  );

  it.effect("uses the subject at delivery, not at launch", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, timing, about } = yield* twoSubjects;
        yield* ask(chat, "t1", 10, about(attachments));
        yield* report("r1", 20, "timing-worker");
        expect(yield* failure(filing.showResult(during(chat, "r1"), timing))).toContain(
          "not discussing",
        );
        yield* ask(chat, "t2", 30, about(timing));
        yield* report("r2", 40, "timing-worker");
        yield* filing.showResult(during(chat, "r2"), timing);
      }),
    ),
  );

  it.effect("treats a worker without a to-do as uncertain", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, about } = yield* twoSubjects;
        yield* ask(chat, "t1", 10, about(attachments));
        yield* report("r1", 20, "stranger");
        expect(yield* failure(filing.showResult(during(chat, "r1"), attachments))).toContain(
          "Nothing this turn received",
        );
      }),
    ),
  );

  const handleId = "10000000-0000-4000-8000-000000000003";
  /** The user's turn starts work, as the chat's operations record it. */
  const start = (
    turnId: string,
    command: string,
    input: SentWork["input"],
    result: SentWork["result"],
    scope = chat,
  ) =>
    Effect.gen(function* () {
      const context = during(scope, turnId);
      yield* filing.fileWork(context, { command, input, result });
      yield* rememberSent(context, { command, input, result, toolCallId: `call-${turnId}` });
    });
  const startSubagent = (turnId: string, handle = handleId, scope = chat) =>
    start(turnId, "subagents.start", { task: "Research" }, { handleId: handle }, scope);
  /** A finished subagent. Cake saves what a Project Chat's worker said before it reports. */
  const subagentReport = Effect.fnUntraced(function* (
    turnId: string,
    at: number,
    { handle = handleId, scope = chat }: { handle?: string; scope?: ChatScope } = {},
  ) {
    const parent = scope.sideChatId ?? scope.chatId;
    const worker = yield* workerCapture(parent, undefined, handle, "Research");
    yield* (
      worker?.capture({
        integration: "pi",
        entries: [{ id: turnId, role: "assistant", text: "Found it", timestamp: at - 1 }],
      }) ?? Effect.void
    );
    const { text, internal } = subagentCompletionInput(
      {
        ...researchOrigin,
        handleId: handle,
        projectPath: project,
        streaming: false,
        reportRef: subagentLink(parent, handle, turnId),
        parts: [{ id: "p", kind: "text", role: "assistant", text: "Found it", status: "complete" }],
      },
      turnId,
    );
    const input = { turnId, text, internal };
    const subject = yield* filing.reportedTodo(scope, input);
    if (subject) yield* (yield* ChatMemoryStorage).placeTurn(scope, { id: turnId, at }, subject);
    yield* rememberReceived(scope, "session", input, at);
  });

  it.effect("shows a subagent's result on the current topic", () =>
    withPermanentChats(
      Effect.gen(function* () {
        for (const [scope, topic] of [
          [chat, "codex"],
          [cakeChat, "global"],
        ] as const) {
          yield* ask(scope, "t1", 10, { subject: topicNamed(topic) });
          yield* startSubagent("t1", handleId, scope);
          yield* subagentReport("r1", 20, { scope });
          yield* filing.showResult(during(scope, "r1"), `topic-${topic}`);
        }
      }),
    ),
  );

  it.effect("shows a delegated session's result on the current topic", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments } = yield* twoSubjects;
        yield* ask(chat, "t1", 10, { subject: topicNamed("codex") });
        yield* start("t1", "sessions.send", { text: "Look" }, { target: { sessionId: "helper" } });
        yield* report("r1", 20, "helper");
        yield* filing.showResult(during(chat, "r1"), "topic-codex");

        // A new session has a to-do of its own, and the agent put the message back into the topic.
        yield* start(
          "t1",
          "sessions.create",
          { initialPrompt: "Check" },
          { sessionId: "attachments-worker" },
        );
        expect((yield* (yield* ChatMemoryStorage).currentSubject(chat))?.id).toBe(attachments);
        yield* filing.setSubject(during(chat, "t1"), { newTopic: "Codex" });
        const topic = (yield* (yield* ChatMemoryStorage).currentSubject(chat))?.id;
        assert.ok(topic);
        const plan = todos.planDelegatedReviews((yield* ApplicationState).snapshot())({
          sessionId: "attachments-worker",
          id: "delegated-completion:r2",
          reason: mergeReview.disabled,
          settledAt: null,
        });
        assert.ok(plan);
        yield* todos.reviewDelegatedResult(plan, Effect.succeed("review"));
        yield* report("r2", 30, "attachments-worker");
        yield* filing.showResult(during(chat, "r2"), topic);
        expect((yield* todos.read(project, attachments)).needsAttention).toBe(false);
      }),
    ),
  );

  it.effect("shows a result whose topic becomes a to-do only when it arrives", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("codex") });
        yield* startSubagent("t1");
        yield* answer(chat, "t1", 11);
        yield* subagentReport("r1", 20);
        const now = during(chat, "r1");
        const { todoId } = yield* filing.promoteTopic(now, {
          topicId: "topic-codex",
          title: "Codex integration",
        });
        const { revision } = yield* todos.read(project, todoId);
        yield* todos.update(project, {
          id: todoId,
          expectedRevision: revision,
          associations: [
            { kind: "subagent", parentSessionId: chat.chatId, handleId, title: "Research" },
          ],
        });
        yield* filing.showResult(now, todoId);
        // Work that this turn starts is still about what the user asked.
        const next = "10000000-0000-4000-8000-000000000004";
        yield* startSubagent("r1", next);
        yield* subagentReport("r2", 30, { handle: next });
        yield* filing.showResult(during(chat, "r2"), todoId);
      }),
    ),
  );

  it.effect("shows the result of a subagent that got its to-do at launch", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { about } = yield* twoSubjects;
        const { id } = yield* todos.create(project, {
          title: "Codex integration",
          description: "",
          associations: [
            { kind: "subagent", parentSessionId: chat.chatId, handleId, title: "Research" },
          ],
        });
        yield* ask(chat, "t1", 10, about(id));
        yield* subagentReport("r1", 20);
        yield* filing.showResult(during(chat, "r1"), id);
      }),
    ),
  );

  it.effect("refuses a result after the user moved on, whatever the agent files", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, about } = yield* twoSubjects;
        const memory = yield* ChatMemoryStorage;
        yield* ask(chat, "t1", 10, { subject: topicNamed("codex") });
        yield* startSubagent("t1");
        yield* ask(chat, "t2", 20, { subject: topicNamed("holidays") });
        yield* subagentReport("r1", 30);
        const first = during(chat, "r1");
        expect(yield* failure(filing.showResult(first, "topic-codex"))).toContain("not discussing");
        expect(yield* failure(filing.showResult(first, "topic-holidays"))).toContain(
          "Nothing this turn received",
        );

        yield* ask(chat, "t3", 40, about(attachments));
        yield* subagentReport("r2", 50);
        const second = during(chat, "r2");
        yield* todos.update(project, {
          id: attachments,
          expectedRevision: (yield* todos.read(project, attachments)).revision,
          associations: [
            { kind: "subagent", parentSessionId: chat.chatId, handleId, title: "Research" },
          ],
        });
        yield* filing.setSubject(second, { todoId: attachments });
        yield* filing.promoteTopic(second, { topicId: "topic-codex", todoId: attachments });
        expect(yield* failure(filing.showResult(second, attachments))).toContain(
          "Nothing this turn received",
        );
        expect((yield* memory.currentSubject(chat))?.id).toBe(attachments);
      }),
    ),
  );

  it.effect("keeps work that a side chat started out of the main chat", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("codex") });
        yield* ask(sideChat, "s1", 11);
        const sent = { target: { sessionId: "helper" } };
        yield* start("s1", "sessions.send", { text: "Look" }, sent, sideChat);
        yield* report("r1", 20, "helper");
        expect(yield* failure(filing.showResult(during(chat, "r1"), "topic-codex"))).toContain(
          "Nothing this turn received",
        );
      }),
    ),
  );

  it.effect("restores the answer to a message that arrived during background work", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, about } = yield* twoSubjects;
        yield* ask(chat, "t1", 10, about(attachments));
        yield* report("r1", 20, "attachments-worker");
        yield* answer(chat, "r1", 21, { text: "Reading the report", messageId: "e1" });
        yield* ask(chat, "t2", 25, about(attachments));
        yield* answer(chat, "r1", 26, { text: "Yes, both files", messageId: "e2" });
        expect(yield* restored).toEqual(["question t1", "question t2", "Yes, both files"]);
      }),
    ),
  );

  it.effect("restores the answer to a subagent's report as a background turn", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, about } = yield* twoSubjects;
        yield* ask(chat, "t1", 10, about(attachments));
        yield* startSubagent("t1");
        yield* answer(chat, "t1", 11);
        yield* subagentReport("r1", 20);
        yield* answer(chat, "r1", 21, { text: "Waiting for the other worker", messageId: "e1" });
        const rows = ["question t1", "answer t1"];
        expect(yield* restored).toEqual(rows);
        // It still counts as the user's once they write, or once it shows its result.
        yield* subagentReport("r2", 30);
        yield* ask(chat, "t2", 35, about(attachments));
        yield* answer(chat, "r2", 36, { text: "Yes, both files", messageId: "e2" });
        expect(yield* restored).toEqual([...rows, "question t2", "Yes, both files"]);
      }),
    ),
  );

  it.effect("knows a background turn whose start is on an earlier page", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { attachments, about } = yield* twoSubjects;
        yield* ask(chat, "t1", 10, about(attachments));
        yield* answer(chat, "t1", 11, { messageId: "e1" });
        yield* report("r1", 20, "attachments-worker");
        yield* answer(chat, "r1", 21, { text: "Review has started", messageId: "e2" });
        const row = (entryId: string, role: "user" | "assistant" = "assistant") => ({
          id: entryId,
          entryId,
          kind: "text" as const,
          role,
          text: entryId,
          status: "complete" as const,
        });
        const times = yield* timeline(
          { address: chat.chatId, scope: chat, workingDirectory: "/", sessionDirectory: "/" },
          "session",
        );
        const quiet = (...rows: ReturnType<typeof row>[]) =>
          withQuietStart(rows, times).flatMap((part) =>
            part.kind === "text" && part.quietTurn ? [part.id] : [],
          );
        // Memory has only the last reply of a turn; what came before it is of the same turn.
        expect(quiet(row("interim"), row("e2"), row("next", "user"), row("unsaved"))).toEqual([
          "interim",
          "e2",
        ]);
        expect(quiet(row("interim"), row("e1"), row("next", "user"), row("e2"))).toEqual([]);
        expect(quiet(row("e1"), row("interim"), row("e2"))).toEqual(["interim", "e2"]);
      }),
    ),
  );
});
