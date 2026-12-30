import { it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentMessageSave,
  ChatMessageSave,
  ChatSubjectTarget,
} from "../../../../src/contracts/cake-chats/chat-memory";
import {
  CHAT_MEMORY_DATABASE,
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../../src/services/storage/ChatMemoryStorage";

const chatId = "project-chat:a";
const otherChat = "project-chat:b";
const globalChat = "global";
const todoId = "7c0a5f0e-53f1-4d1c-9d34-0a7b8d0c1e11";
const todo: ChatSubjectTarget = { _tag: "Todo", id: todoId, chatId };
const topic = (id: string): ChatSubjectTarget => ({ _tag: "Topic", id: `topic-${id}` });
const newTopic = (id: string, title = `Topic ${id}`): ChatSubjectTarget => ({
  _tag: "NewTopic",
  id: `topic-${id}`,
  title,
});

const sameTurn = { _tag: "SameTurn", otherwise: topic("main") } as const;

const directory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "cake-chat-memory-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);
const user = (
  turnId: string,
  createdAt: number,
  subject: ChatMessageSave["subject"],
  extra?: Partial<ChatMessageSave>,
): ChatMessageSave => ({
  key: turnId,
  chatId,
  role: "user",
  text: `message ${turnId}`,
  createdAt,
  turnId,
  sourceSessionId: "s1",
  subject,
  ...extra,
});
const reply = (
  turnId: string,
  createdAt: number,
  subject: ChatMessageSave["subject"],
  extra?: Partial<ChatMessageSave>,
) =>
  user(turnId, createdAt, subject, {
    key: `s1:reply-${turnId}`,
    role: "assistant",
    text: `reply ${turnId}`,
    messageId: `reply-${turnId}`,
    ...extra,
  });

const agentMessage = (key: string, extra?: Partial<AgentMessageSave>): AgentMessageSave => ({
  key,
  chatId,
  direction: "received",
  agent: "cake://session/worker",
  agentTitle: "Toolbar worker",
  text: `report ${key}`,
  createdAt: 15,
  turnId: "t1",
  sourceSessionId: "s1",
  ref: `cake://session/worker?message=${key}`,
  otherwise: topic("main"),
  ...extra,
});

const withMemory = <A, E>(use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const path = yield* directory;
    return yield* Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      for (const [sessionId, chat, sideChatId] of [
        ["s1", chatId, undefined],
        ["other", otherChat, undefined],
        ["global", globalChat, undefined],
        ["side", chatId, "side-1"],
      ] as const)
        yield* memory.startSource({
          sessionId,
          chatId: chat,
          ...(sideChatId ? { sideChatId } : null),
          integration: "pi",
          startedAt: 1,
          reason: sideChatId ? "fork" : "first",
        });
      return yield* use(memory);
    }).pipe(Effect.provide(makeChatMemoryStorageLive(path)));
  });
const ids = (items: readonly { readonly id: string }[]) => items.map((item) => item.id);

describe("ChatMemoryStorage", () => {
  it.effect("keeps dialogue across restarts in a private file", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      yield* Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        yield* memory.startSource({
          sessionId: "s1",
          chatId,
          integration: "cake.claude",
          startedAt: 5,
          reason: "first",
        });
        yield* memory.save([user("t1", 10, newTopic("one"))]);
      }).pipe(Effect.provide(makeChatMemoryStorageLive(path)));
      yield* Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        expect(yield* memory.sources({ chatId })).toMatchObject([
          { sessionId: "s1", integration: "cake.claude" },
        ]);
        expect(yield* memory.sourceIds()).toEqual(["s1"]);
        expect(yield* memory.currentSubject({ chatId })).toMatchObject({
          id: "topic-one",
          title: "Topic one",
          firstMessageAt: 10,
          lastMessageAt: 10,
          messageCount: 1,
        });
      }).pipe(Effect.provide(makeChatMemoryStorageLive(path)));
      const { mode } = yield* Effect.promise(() => stat(join(path, CHAT_MEMORY_DATABASE)));
      expect(mode & 0o777).toBe(0o600);
    }),
  );

  it.effect("does not duplicate a message or undo its filing when a save is repeated", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("one"))]);
        yield* memory.file({ chatId }, ["t1"], todo);
        yield* memory.save([user("t1", 10, newTopic("one"), { messageId: "entry-1" })]);
        const { messages } = yield* memory.subjectMessages({ subjectId: todoId, limit: 10 });
        expect(messages).toMatchObject([{ key: "t1", messageId: "entry-1" }]);
        expect(ids(yield* memory.recentSubjects({ chatId }, 10))).toEqual([todoId]);
        expect(yield* memory.message(chatId, "entry-1")).toMatchObject({ sourceSessionId: "s1" });
        expect(yield* memory.message(otherChat, "entry-1")).toBeUndefined();
      }),
    ),
  );

  it.effect("keeps and finds the last text of a message that the user edited", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("one"), { text: "Fix the header" })]);
        yield* memory.save([user("t1", 20, newTopic("one"), { text: "Fix the footer" })]);
        expect(yield* memory.sourceMessages("s1")).toMatchObject([
          { text: "Fix the footer", createdAt: 10 },
        ]);
        const search = (query: string) => memory.search({ scope: { chatId }, query, limit: 5 });
        expect(yield* search("footer")).toHaveLength(1);
        expect(yield* search("header")).toEqual([]);
      }),
    ),
  );

  it.effect("keeps comments apart from the text, and finds both", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const attached = "Comment on “the header”: too tall";
        yield* memory.save([
          user("t1", 10, newTopic("one"), { text: "Look here", attached }),
          user("t2", 11, topic("one"), { text: "", attached: "Attached: plan.pdf" }),
        ]);
        yield* memory.save([user("t1", 10, topic("one"), { text: "Look there", attached })]);
        expect(yield* memory.sourceMessages("s1")).toMatchObject([
          { text: "Look there", attached },
          { text: "", attached: "Attached: plan.pdf" },
        ]);
        const search = (query: string) =>
          memory
            .search({ scope: { chatId }, query, limit: 5 })
            .pipe(Effect.map((matches) => matches.map(({ excerpt }) => excerpt)));
        expect(yield* search("tall")).toEqual([`Look there\n${attached}`]);
        expect(yield* search("there")).toHaveLength(1);
        expect(yield* search("plan")).toEqual(["Attached: plan.pdf"]);
      }),
    ),
  );

  it.effect("moves a whole turn, and files a later reply where its message is by then", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([
          user("t1", 10, newTopic("one")),
          reply("t1", 11, { _tag: "SameTurn", otherwise: todo }),
          user("t2", 20, topic("one")),
        ]);
        const moved = yield* memory.file({ chatId }, ["t2"], newTopic("two"));
        expect(moved).toMatchObject({ id: "topic-two", messageCount: 1 });
        yield* memory.save([reply("t2", 21, { _tag: "SameTurn", otherwise: topic("one") })]);
        yield* memory.file({ chatId }, ["t1"], topic("two"));
        const { messages } = yield* memory.subjectMessages({ subjectId: "topic-two", limit: 10 });
        expect(messages.map((message) => message.text)).toEqual([
          "message t1",
          "reply t1",
          "message t2",
          "reply t2",
        ]);
        // Nothing is left under the first topic, so it is gone.
        expect(yield* memory.subjects(["topic-one"])).toEqual([]);
      }),
    ),
  );

  it.effect("rejects an unknown topic, another chat's topic and an unknown message", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("one"))]);
        for (const attempt of [
          memory.file({ chatId }, ["t1"], topic("missing")),
          memory.file({ chatId }, ["missing"], topic("one")),
          memory.save([
            user("t9", 10, topic("one"), { chatId: otherChat, sourceSessionId: "other" }),
          ]),
        ])
          expect(yield* Effect.flip(attempt)).toMatchObject({ _tag: "ChatMemoryError" });
        expect(yield* memory.currentSubject({ chatId })).toMatchObject({ messageCount: 1 });
        expect(yield* memory.currentSubject({ chatId: otherChat })).toBeUndefined();
      }),
    ),
  );

  it.effect("turns a topic into a to-do and renames one", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("one")), user("t2", 20, newTopic("two"))]);
        expect(yield* memory.moveTopic("topic-one", todo)).toMatchObject({
          id: todoId,
          kind: "todo",
        });
        yield* memory.renameTopic("topic-two", "Better title");
        expect(yield* memory.recentSubjects({ chatId }, 10)).toMatchObject([
          { id: "topic-two", title: "Better title" },
          { id: todoId },
        ]);
        expect(yield* Effect.flip(memory.moveTopic(todoId, topic("two")))).toMatchObject({
          operation: "moveTopic",
        });
      }),
    ),
  );

  it.effect("finds subjects by the dates of their messages, not by when they were last used", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([
          user("t1", 100, newTopic("both")),
          user("t2", 110, newTopic("yesterday")),
          user("t3", 200, topic("both")),
          user("t4", 210, newTopic("today")),
        ]);
        expect(yield* memory.subjectsDiscussed({ chatId }, { from: 100, to: 200 })).toMatchObject([
          { id: "topic-yesterday" },
          { id: "topic-both", lastMessageAt: 100, messageCount: 1 },
        ]);
        expect(ids(yield* memory.recentSubjects({ chatId }, 2))).toEqual([
          "topic-today",
          "topic-both",
        ]);
      }),
    ),
  );

  it.effect("ranks text matches in one chat, one subject or one period", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const filler = " with many other words about something else entirely".repeat(5);
        yield* memory.save([
          user("t1", 10, newTopic("one"), { text: `The toolbar${filler}` }),
          user("t2", 20, newTopic("two"), { text: "Toolbar height is wrong" }),
          user("t3", 30, newTopic("three"), {
            text: "Toolbar height elsewhere",
            chatId: otherChat,
            sourceSessionId: "other",
          }),
        ]);
        const search = (extra: Partial<Parameters<typeof memory.search>[0]> = {}) =>
          memory
            .search({ scope: { chatId }, query: "the toolbar height", limit: 10, ...extra })
            .pipe(Effect.map((matches) => matches.map(({ message }) => message.key)));
        expect(yield* search()).toEqual(["t2", "t1"]);
        expect(yield* search({ subjectId: "topic-one" })).toEqual(["t1"]);
        expect(yield* search({ period: { from: 0, to: 20 } })).toEqual(["t1"]);
        expect(yield* search({ scope: { chatId: otherChat } })).toEqual(["t3"]);
        // Query text is never FTS syntax.
        expect(yield* search({ query: '" OR NEAR(' })).toEqual([]);
        expect(yield* search({ query: "?!" })).toEqual([]);
      }),
    ),
  );

  it.effect("shares a to-do's dialogue between its project's chat and Cake Chat", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([
          user("t1", 10, todo),
          user("g1", 20, todo, {
            chatId: globalChat,
            sourceSessionId: "global",
            text: "Asked in Cake Chat",
          }),
          user("g2", 30, newTopic("global"), { chatId: globalChat, sourceSessionId: "global" }),
        ]);
        expect(yield* memory.recentSubjects({ chatId }, 10)).toMatchObject([
          { id: todoId, lastMessageAt: 20, messageCount: 2 },
        ]);
        const found = yield* memory.search({
          scope: { chatId },
          query: "asked",
          limit: 10,
        });
        expect(found).toMatchObject([{ message: { chatId: globalChat } }]);
        expect(ids(yield* memory.recentSubjects({ chatId: globalChat }, 10))).toEqual([
          "topic-global",
          todoId,
        ]);
      }),
    ),
  );

  const openedTodo = { _tag: "AttentionItem", todoId, title: "Fix login" } as const;
  it.effect("knows which older turns opened a to-do, from before it saved what was opened", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const opened = <A, E>(use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>) =>
        Effect.flatMap(ChatMemoryStorage, use).pipe(
          Effect.provide(makeChatMemoryStorageLive(path)),
        );
      yield* opened((memory) =>
        memory.placeTurn({ chatId }, { id: "opened", at: 15, opened: openedTodo }, todo),
      );
      const db = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
      db.exec(`DROP TABLE started_work; DROP TABLE current_reports; DROP TABLE captured_reports;
        ALTER TABLE turn_subjects DROP COLUMN opened_todo; PRAGMA user_version = 2;`);
      db.close();
      expect(yield* opened((memory) => memory.openedTurns(chatId))).toEqual([
        { turnId: "opened", todoId },
      ]);
      expect(yield* opened((memory) => memory.currentReporters(chatId, ["opened"]))).toEqual([]);
      expect(yield* opened((memory) => memory.backgroundTurns(chatId))).toEqual(new Map());
    }),
  );

  it.effect(
    "keeps the skills and instructions of a chat, also in a file from before it could",
    () =>
      Effect.gen(function* () {
        const path = yield* directory;
        const opened = <A, E>(use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>) =>
          Effect.flatMap(ChatMemoryStorage, use).pipe(
            Effect.provide(makeChatMemoryStorageLive(path)),
          );
        const source = {
          sessionId: "s1",
          chatId,
          integration: "pi",
          startedAt: 1,
          reason: "first",
        } as const;
        yield* opened((memory) =>
          memory
            .startSource(source)
            .pipe(Effect.andThen(memory.save([user("t1", 10, newTopic("main"))]))),
        );
        const db = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
        db.exec("DROP TABLE ephemeral_instructions; PRAGMA user_version = 10;");
        db.close();
        const item = {
          id: "00000000-0000-4000-8000-000000000001",
          kind: "skill",
          name: "plain",
          text: "Use plain words.",
          addedBy: "user",
          addedAt: 20,
        } as const;
        expect(yield* opened((memory) => memory.ephemeralInstructions({ chatId }))).toEqual([]);
        yield* opened((memory) => memory.changeEphemeralInstructions({ chatId }, () => [item]));
        expect(yield* opened((memory) => memory.ephemeralInstructions({ chatId }))).toEqual([item]);
        expect(
          yield* opened((memory) => memory.ephemeralInstructions({ chatId, sideChatId: "aside" })),
        ).toEqual([]);
        expect(yield* opened((memory) => memory.sources({ chatId }))).toEqual([source]);
        expect(yield* opened((memory) => memory.turns({ chatId }, ["t1"]))).toEqual(["t1"]);
      }),
  );

  it.effect("keeps what its agent was told is open, also in a file from before it could", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const opened = <A, E>(use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>) =>
        Effect.flatMap(ChatMemoryStorage, use).pipe(
          Effect.provide(makeChatMemoryStorageLive(path)),
        );
      yield* opened((memory) =>
        memory
          .startSource({
            sessionId: "s1",
            chatId,
            integration: "pi",
            startedAt: 1,
            reason: "first",
          })
          .pipe(Effect.andThen(memory.save([user("t1", 10, newTopic("main"))]))),
      );
      const db = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
      db.exec("DROP TABLE told_open; PRAGMA user_version = 12;");
      db.close();
      const told = (scope: { chatId: string; sideChatId?: string }) =>
        opened((memory) => memory.toldOpen(scope));
      expect(yield* told({ chatId })).toBe(false);
      for (const open of [true, true])
        yield* opened((memory) => memory.saveToldOpen({ chatId }, open));
      expect(yield* told({ chatId })).toBe(true);
      expect(yield* told({ chatId, sideChatId: "aside" })).toBe(false);
      yield* opened((memory) => memory.saveToldOpen({ chatId }, false));
      expect(yield* told({ chatId })).toBe(false);
      expect(yield* opened((memory) => memory.turns({ chatId }, ["t1"]))).toEqual(["t1"]);
    }),
  );

  it.effect("closes what had reached its end time, and keeps the rest without one", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const opened = <A, E>(use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>) =>
        Effect.flatMap(ChatMemoryStorage, use).pipe(
          Effect.provide(makeChatMemoryStorageLive(path)),
        );
      const item = (index: number, name: string) => ({
        id: `00000000-0000-4000-8000-00000000000${index}`,
        kind: "skill" as const,
        name,
        text: `Text of "${name}"\nwith a second line`,
        addedBy: "user" as const,
        addedAt: 20,
        sourceSessionId: "s1",
      });
      const [passed, future, removed, endless] = [
        item(1, "passed"),
        item(2, "future"),
        { ...item(3, "removed"), closedBy: "agent" as const },
        item(4, "endless"),
      ];
      yield* opened((memory) => memory.changeEphemeralInstructions({ chatId }, () => [endless]));
      const hour = 3_600_000;
      const db = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
      db.prepare("UPDATE ephemeral_instructions SET items = ?").run(
        JSON.stringify([
          { ...passed, endsAt: Date.now() - hour },
          { ...future, endsAt: Date.now() + hour },
          { ...removed, endsAt: Date.now() - hour },
          endless,
        ]),
      );
      db.exec("PRAGMA user_version = 11;");
      db.close();
      expect(yield* opened((memory) => memory.ephemeralInstructions({ chatId }))).toEqual([
        { ...passed, closedBy: "user" },
        future,
        removed,
        endless,
      ]);
      const after = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
      expect(
        JSON.stringify(after.prepare("SELECT items FROM ephemeral_instructions").all()),
      ).not.toContain("endsAt");
      after.close();
    }),
  );

  it.effect("stays on the to-do the user opened, but a late reply does not move the chat", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const current = Effect.map(memory.currentSubject({ chatId }), (subject) => subject?.id);
        yield* memory.save([user("t1", 10, newTopic("main"))]);
        yield* memory.placeTurn({ chatId }, { id: "opened", at: 15, opened: openedTodo }, todo);
        expect(yield* memory.openedTurns(chatId)).toEqual([
          { turnId: "opened", todoId, opened: openedTodo },
        ]);
        yield* memory.save([reply("opened", 20, sameTurn)]);
        expect(yield* current).toBe(todoId);
        yield* memory.save([user("t2", 30, newTopic("later")), reply("t1", 40, todo)]);
        expect(yield* current).toBe("topic-later");
      }),
    ),
  );

  it.effect(
    "files the answer to a report where its turn was placed, not as the user's subject",
    () =>
      withMemory((memory) =>
        Effect.gen(function* () {
          const scope = { chatId };
          yield* memory.save([user("t1", 10, newTopic("main"))]);
          const place = (target: ChatSubjectTarget) =>
            memory.placeTurn(scope, { id: "report", at: 15 }, target);
          expect(yield* place(newTopic("first"))).toMatchObject({
            title: "Topic first",
            messageCount: 0,
          });
          yield* place(newTopic("second"));
          yield* memory.save([
            { ...reply("report", 20, sameTurn), interim: true },
            reply("report-2", 21, sameTurn, { turnId: "report" }),
          ]);
          expect(yield* memory.subjects(["topic-first"])).toEqual([]);
          expect(yield* memory.subjects(["topic-second"])).toMatchObject([{ messageCount: 2 }]);
          expect(yield* memory.currentSubject(scope)).toMatchObject({ id: "topic-main" });
          expect(yield* memory.turns(scope, ["report", "missing"])).toEqual(["report"]);

          // Moving it later leaves nothing behind.
          yield* memory.file(scope, ["report"], topic("main"));
          yield* memory.save([reply("report-3", 30, sameTurn, { turnId: "report" })]);
          expect(ids(yield* memory.recentSubjects(scope, 10))).toEqual(["topic-main"]);
          const recreated = yield* place(newTopic("second"));
          expect(recreated).toMatchObject({ messageCount: 3 });
        }),
      ),
  );

  it.effect("no longer calls a message a step once it turns out to end the reply", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const steps = Effect.map(memory.sourceMessages("s1"), (messages) =>
          messages.map(({ interim }) => interim),
        );
        const message = reply("t1", 20, newTopic("main"));
        yield* memory.save([{ ...message, interim: true }]);
        expect(yield* steps).toEqual([true]);
        yield* memory.save([message]);
        expect(yield* steps).toEqual([undefined]);
        yield* memory.save([{ ...message, interim: true }]);
        expect(yield* steps).toEqual([undefined]);
      }),
    ),
  );

  it.effect("keeps a side chat out of memory until it is merged", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const side = { chatId, sideChatId: "side-1" };
        const inSide = { sideChatId: "side-1", sourceSessionId: "side" };
        yield* memory.save([user("t1", 10, newTopic("main"))]);
        expect(yield* memory.currentSubject(side)).toMatchObject({ id: "topic-main" });
        yield* memory.save([
          user("s1", 20, topic("main"), { ...inSide, text: "aside about the toolbar" }),
          user("s2", 30, newTopic("side"), inSide),
          user("t2", 40, newTopic("later")),
        ]);
        const search = memory.search({ scope: { chatId }, query: "aside", limit: 10 });
        expect(ids(yield* memory.recentSubjects({ chatId }, 10))).toEqual([
          "topic-later",
          "topic-main",
        ]);
        expect(yield* memory.subjects(["topic-main"])).toMatchObject([{ lastMessageAt: 10 }]);
        expect(yield* search).toEqual([]);
        expect(yield* memory.currentSubject({ chatId })).toMatchObject({ id: "topic-later" });
        // The side chat itself sees both.
        expect(ids(yield* memory.recentSubjects(side, 10))).toEqual([
          "topic-later",
          "topic-side",
          "topic-main",
        ]);
        expect(yield* memory.currentSubject(side)).toMatchObject({ id: "topic-side" });

        const merged = yield* memory.mergeSideChat(side, 50);
        expect(ids(merged).toSorted()).toEqual(["topic-main", "topic-side"]);
        expect(yield* search).toHaveLength(1);
        // Merging counts as discussing its subjects, but does not change what is current.
        expect(ids(yield* memory.recentSubjects({ chatId }, 10))).toEqual([
          "topic-side",
          "topic-main",
          "topic-later",
        ]);
        expect(yield* memory.currentSubject({ chatId })).toMatchObject({ id: "topic-later" });
      }),
    ),
  );

  it.effect("pages a subject from its newest messages back", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        // Several messages can share a timestamp.
        yield* memory.save(
          [1, 2, 3, 4, 5].map((n) => user(`t${n}`, n < 3 ? 10 : 20, newTopic("one"))),
        );
        const keys: string[][] = [];
        let before: string | undefined;
        do {
          const page = yield* memory.subjectMessages({
            subjectId: "topic-one",
            limit: 2,
            ...(before ? { before } : null),
          });
          keys.push(page.messages.map((message) => message.key));
          before = page.before;
        } while (before);
        expect(keys).toEqual([["t4", "t5"], ["t2", "t3"], ["t1"]]);
        expect((yield* memory.sourceMessages("s1")).map((message) => message.key)).toEqual([
          "t1",
          "t2",
          "t3",
          "t4",
          "t5",
        ]);
      }),
    ),
  );

  it.effect("finds the user messages of turns, in this chat only", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([
          user("t2", 20, newTopic("one")),
          user("t1", 10, newTopic("one")),
          reply("t1", 11, newTopic("one")),
        ]);
        const keys = (messages: readonly { readonly key: string }[]) =>
          messages.map(({ key }) => key);
        expect(keys(yield* memory.userMessages({ chatId }, ["t2", "t1", "automatic"]))).toEqual([
          "t1",
          "t2",
        ]);
        expect(yield* memory.userMessages({ chatId: otherChat }, ["t1"])).toEqual([]);
      }),
    ),
  );

  it.effect("keeps a note with the to-dos it reports, until a message carries it", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const scope = { chatId, sideChatId: "side-1" };
        const other = { chatId, sideChatId: "side-2" };
        yield* memory.addSideChatTodo(scope, "todo-a");
        yield* memory.addSideChatTodo(scope, "todo-a");
        yield* memory.addSideChatTodo(scope, "todo-b");
        yield* memory.addSideChatTodo(other, "todo-c");
        expect(yield* memory.sideChatTodos(scope)).toEqual(["todo-a", "todo-b"]);
        const note = { key: "n1", chatId, createdAt: 5, title: "Merged", text: "Read it" };
        yield* memory.addNote({ ...note, todoIds: ["todo-a"] });
        yield* memory.addNote({ ...note, title: "Repeated" });
        expect(yield* memory.sideChatTodos(scope)).toEqual(["todo-b"]);
        expect(yield* memory.sideChatTodos(other)).toEqual(["todo-c"]);
        expect(yield* memory.pendingNotes(chatId)).toEqual([note]);
        expect(yield* memory.pendingNotes(otherChat)).toEqual([]);
        yield* memory.notesCarried(chatId, ["n1"], "t1");
        yield* memory.notesCarried(chatId, ["n1"], "t2");
        expect(yield* memory.pendingNotes(chatId)).toEqual([]);
        expect(yield* memory.notes(chatId)).toEqual([{ ...note, turnId: "t1" }]);
      }),
    ),
  );

  it.effect("keeps what a session was started with, and the model chosen for the chat", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const configuration = {
          provider: "openai",
          modelId: "gpt-5.6",
          thinkingLevel: "low",
          fastMode: false,
        } as const;
        const source = {
          sessionId: "s2",
          chatId,
          integration: "pi",
          startedAt: 2,
          reason: "cache-expired",
        } as const;
        const setup = { instructions: "Exactly this text.\n", configuration };
        yield* memory.startSource(source, setup);
        // Starting it again must not replace the prompt that its cache depends on.
        yield* memory.startSource(source, { ...setup, instructions: "Other text" });
        expect(yield* memory.sourceSetup("s2")).toEqual(setup);
        expect(yield* memory.sourceSetup("s1")).toBeUndefined();

        const side = { chatId, sideChatId: "side-1" };
        expect(yield* memory.chosenConfiguration({ chatId })).toBeUndefined();
        yield* memory.chooseConfiguration({ chatId }, configuration);
        yield* memory.chooseConfiguration({ chatId }, { ...configuration, modelId: "gpt-5.7" });
        expect(yield* memory.chosenConfiguration({ chatId })).toMatchObject({ modelId: "gpt-5.7" });
        expect(yield* memory.chosenConfiguration(side)).toBeUndefined();
      }),
    ),
  );

  it.effect("moves a message to the session that received it, and forgets a withdrawn one", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.startSource({
          sessionId: "s2",
          chatId,
          integration: "pi",
          startedAt: 2,
          reason: "model-changed",
        });
        yield* memory.save([user("t1", 10, newTopic("one")), user("t2", 20, topic("one"))]);
        yield* memory.save([
          user("t1", 30, topic("one"), { sourceSessionId: "s2", messageId: "entry-1" }),
        ]);
        yield* memory.forget(chatId, ["t2"]);
        expect(yield* memory.sourceMessages("s1")).toEqual([]);
        expect(yield* memory.sourceMessages("s2")).toMatchObject([
          { key: "t1", messageId: "entry-1", createdAt: 10 },
        ]);
        expect(yield* memory.activity({ chatId })).toEqual({
          messageCount: 1,
          firstMessageAt: 10,
          lastMessageAt: 10,
        });
        expect(yield* memory.activity({ chatId: otherChat })).toBeUndefined();
        const found = yield* memory.search({ scope: { chatId }, query: "message", limit: 5 });
        expect(found.length).toBe(1);
      }),
    ),
  );

  it.effect("opens a database from before messages between agents without losing dialogue", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const opened = <A, E>(use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>) =>
        Effect.flatMap(ChatMemoryStorage, use).pipe(
          Effect.provide(makeChatMemoryStorageLive(path)),
        );
      yield* opened((memory) =>
        Effect.gen(function* () {
          yield* memory.startSource({
            sessionId: "s1",
            chatId,
            integration: "pi",
            startedAt: 1,
            reason: "first",
          });
          yield* memory.save([user("t1", 10, newTopic("main")), reply("t1", 20, sameTurn)]);
        }),
      );
      // Version 1 was the same without these.
      const db = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
      db.exec(`DROP TABLE agent_message_text; DROP TABLE agent_messages;
        ALTER TABLE turn_subjects DROP COLUMN opened_todo; PRAGMA user_version = 1;`);
      db.close();
      yield* opened((memory) =>
        Effect.gen(function* () {
          expect(yield* memory.sourceMessages("s1")).toMatchObject([
            { key: "t1", text: "message t1" },
            { key: "s1:reply-t1", text: "reply t1" },
          ]);
          expect(
            (yield* memory.search({ scope: { chatId }, query: "reply", limit: 5 })).length,
          ).toBe(1);
          yield* memory.saveAgentMessages([agentMessage("r1")]);
          expect(
            (yield* memory.subjectRecords({ subjectId: "topic-main", limit: 5 })).records.map(
              ({ message }) => message.text,
            ),
          ).toEqual(["message t1", "report r1", "reply t1"]);
        }),
      );
    }),
  );

  it.effect("saves a message between agents once, and only fills in a text that was missing", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("main"))]);
        yield* memory.saveAgentMessages([
          agentMessage("r1", { missing: "summary", text: "first line" }),
        ]);
        yield* memory.saveAgentMessages([agentMessage("r1", { createdAt: 99, turnId: "t9" })]);
        yield* memory.saveAgentMessages([agentMessage("r1", { text: "changed" })]);
        const { records } = yield* memory.subjectRecords({ subjectId: "topic-main", limit: 5 });
        expect(records.slice(1)).toMatchObject([
          { message: { text: "report r1", createdAt: 15, turnId: "t1" } },
        ]);
        expect(records[1]?.message).not.toHaveProperty("missing");
        const find = (query: string) =>
          memory.searchAgentMessages({ scope: { chatId }, query, limit: 5 });
        expect(yield* find("line")).toEqual([]);
        expect((yield* find("report")).length).toBe(1);
      }),
    ),
  );

  it.effect("gives the text of a turn's report only if the report was a single answer", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("main"))]);
        const answer = (key: string, turnId: string) =>
          agentMessage(key, { turnId, agent: "cake://subagent/parent/worker" });
        yield* memory.saveAgentMessages([
          answer("single", "single"),
          answer("several:first", "several"),
          answer("several", "several"),
        ]);
        expect(yield* memory.subagentReports("s1")).toMatchObject([
          { turnId: "single", text: "report single" },
        ]);
      }),
    ),
  );

  it.effect("moves a message between agents with its turn, unless it has a to-do of its own", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        yield* memory.save([user("t1", 10, newTopic("main"))]);
        yield* memory.saveAgentMessages([
          agentMessage("follows"),
          agentMessage("own", { todo }),
          // The answer to a report that starts a turn goes where the report is.
          agentMessage("alone", { turnId: "t2", createdAt: 30 }),
        ]);
        const said = (subjectId: string) =>
          Effect.map(memory.subjectRecords({ subjectId, limit: 9 }), ({ records }) =>
            records.map(({ message }) => message.text),
          );
        yield* memory.save([user("t3", 40, newTopic("later")), reply("t2", 50, sameTurn)]);
        expect(yield* said("topic-main")).toEqual([
          "message t1",
          "report follows",
          "report alone",
          "reply t2",
        ]);
        yield* memory.file({ chatId }, ["t1"], topic("later"));
        expect(yield* said("topic-later")).toEqual(["message t1", "report follows", "message t3"]);
        expect(yield* said(todoId)).toEqual(["report own"]);
        yield* memory.moveTopic("topic-later", todo);
        expect(yield* said(todoId)).toEqual([
          "message t1",
          "report follows",
          "report own",
          "message t3",
        ]);
        // They are nothing that the user discussed.
        expect(yield* memory.activity({ chatId })).toMatchObject({ messageCount: 3 });
        expect((yield* memory.subjects([todoId]))[0]?.messageCount).toBe(2);
      }),
    ),
  );

  it.effect("pages dialogue and messages between agents together, and keeps side chats apart", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const side = { chatId, sideChatId: "side-1" };
        yield* memory.save([user("t1", 10, newTopic("main")), reply("t1", 10, sameTurn)]);
        yield* memory.saveAgentMessages([
          agentMessage("a", { createdAt: 10 }),
          agentMessage("b", { createdAt: 10 }),
          agentMessage("c", { createdAt: 12 }),
          agentMessage("aside", { ...side, sourceSessionId: "side", createdAt: 11 }),
        ]);
        const all = (sideChatId?: string) =>
          Effect.gen(function* () {
            const texts: string[] = [];
            let before: string | undefined;
            do {
              const page = yield* memory.subjectRecords({
                subjectId: "topic-main",
                limit: 2,
                ...(sideChatId ? { sideChatId } : null),
                ...(before ? { before } : null),
              });
              texts.unshift(...page.records.map(({ message }) => message.text));
              before = page.before;
            } while (before);
            return texts;
          });
        const main = ["message t1", "reply t1", "report a", "report b", "report c"];
        expect(yield* all()).toEqual(main);
        const merged = [...main.slice(0, 4), "report aside", "report c"];
        expect(yield* all("side-1")).toEqual(merged);
        yield* memory.mergeSideChat(side, 60);
        expect(yield* all()).toEqual(merged);
      }),
    ),
  );

  it.effect("says once when a to-do gets its first message or loses its last one", () =>
    withMemory((memory) =>
      Effect.gen(function* () {
        const told: (readonly string[])[] = [];
        const settle = Effect.repeat(Effect.yieldNow, { times: 20 });
        yield* memory.save([user("t1", 10, newTopic("main"))]);
        yield* memory.discussedTodos().pipe(
          Stream.runForEach((ids) => Effect.sync(() => void told.push([...ids]))),
          Effect.forkChild,
        );
        yield* settle;
        expect(told).toEqual([[]]);

        // What a side chat says is not in the to-do's conversation until it is merged.
        const side = { chatId, sideChatId: "side-1" };
        yield* memory.save([user("aside", 20, todo, { ...side, sourceSessionId: "side" })]);
        yield* memory.placeTurn({ chatId }, { id: "t2", at: 25 }, todo);
        yield* settle;
        expect(told).toEqual([[]]);
        yield* memory.mergeSideChat(side, 30);
        yield* settle;
        expect(told).toEqual([[], [todoId]]);

        // Further messages change nothing.
        yield* memory.save([user("t2", 40, sameTurn), reply("t2", 41, sameTurn)]);
        yield* memory.file({ chatId }, ["aside"], topic("main"));
        yield* settle;
        expect(told).toHaveLength(2);
        yield* memory.file({ chatId }, ["t2"], topic("main"));
        yield* settle;
        expect(told).toEqual([[], [todoId], []]);

        yield* memory.save([user("t3", 50, todo)]);
        yield* settle;
        yield* memory.forget(chatId, ["t3"]);
        yield* settle;
        expect(told).toEqual([[], [todoId], [], [todoId], []]);

        // A session that works on the to-do, and its deletion.
        yield* memory.capture({
          chatId,
          sessionId: "worker",
          title: "Worker",
          integration: "pi",
          subject: { _tag: "Topic", id: "topic-main" },
          todoIds: [todoId],
          messages: [{ messageId: "m1", role: "user", createdAt: 60, text: "Start" }],
        });
        yield* settle;
        expect(told.at(-1)).toEqual([todoId]);
        yield* memory.deleteTodo(chatId, todoId, true, "Gone");
        yield* settle;
        expect(told).toHaveLength(7);
        expect(told.at(-1)).toEqual([]);
      }),
    ),
  );
});
