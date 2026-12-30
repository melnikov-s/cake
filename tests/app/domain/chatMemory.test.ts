import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { UNTITLED_TOPIC_TITLE } from "../../../src/utils/topic-title";
import { upsertProject } from "../../../src/domain/application/application";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as chatMemory from "../../../src/domain/cake-chats/chatMemory";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../src/services/storage/ChatMemoryStorage";

const project = "/project";
const chatId = projectChatSessionId(project);
const scope = { chatId };

const withChat = <A, E>(
  use: Effect.Effect<A, E, ApplicationState | ChatMemoryStorage>,
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "cake-chat-memory-domain-"))),
      (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
    );
    let saved = defaultApplicationState();
    const application = ApplicationState.layer.pipe(
      Layer.provide(
        Layer.succeed(ApplicationStorage, {
          load: () => Effect.sync(() => ({ state: saved, source: "current" as const })),
          save: (next) =>
            Effect.sync(() => {
              saved = next;
            }),
        }),
      ),
    );
    return yield* Effect.gen(function* () {
      yield* upsertProject(project, "Project");
      for (const [sessionId, chat] of [
        ["s1", chatId],
        ["global", CAKE_CHAT_SESSION_ID],
      ] as const)
        yield* (yield* ChatMemoryStorage).startSource({
          sessionId,
          chatId: chat,
          integration: "pi",
          startedAt: 1,
          reason: "first",
        });
      return yield* use;
    }).pipe(Effect.provide(Layer.merge(application, makeChatMemoryStorageLive(directory))));
  }).pipe(Effect.scoped);

const message = (turnId: string, createdAt: number) => ({
  turnId,
  sourceSessionId: "s1",
  text: `message ${turnId}`,
  createdAt,
});

it.effect("continues the current subject, and keeps a reply with the message it answers", () =>
  withChat(
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      yield* chatMemory.rememberUserMessage(scope, message("t1", 10));
      expect(yield* memory.currentSubject(scope)).toMatchObject({ title: UNTITLED_TOPIC_TITLE });
      const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
      const target = yield* chatMemory.todoTarget(chatId, todo.id);
      expect(target).toEqual({ _tag: "Todo", id: todo.id, chatId });
      if (target) yield* memory.file(scope, ["t1"], target);
      yield* chatMemory.rememberReply(scope, { ...message("t1", 11), messageId: "e1" });
      yield* chatMemory.rememberUserMessage(scope, message("t2", 20));
      // A retry of the reply changes nothing.
      yield* chatMemory.rememberReply(scope, { ...message("t1", 11), messageId: "e1" });
      expect(yield* memory.recentSubjects(scope, 10)).toMatchObject([
        { id: todo.id, messageCount: 3 },
      ]);
    }),
  ),
);

it.effect("only the user's recent exchange in this Project Chat qualifies for resumption", () =>
  withChat(
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const id = "topic-design";
      yield* chatMemory.rememberUserMessage(scope, {
        ...message("design", 10),
        subject: { _tag: "NewTopic", title: "Design", id },
      });
      expect(yield* memory.interruptedSubject(chatId, id, 0)).toBeUndefined();
      yield* chatMemory.rememberUserMessage(scope, {
        ...message("voice", 20),
        subject: { _tag: "NewTopic", title: "Voice isolation" },
      });
      yield* chatMemory.rememberReply(scope, { ...message("design", 30), messageId: "late" });
      expect(yield* memory.interruptedSubject(chatId, id, 9)).toEqual({ title: "Design", at: 10 });
      expect(yield* memory.interruptedSubject(chatId, id, 10)).toBeUndefined();
      expect(yield* memory.interruptedSubject(CAKE_CHAT_SESSION_ID, id, 0)).toBeUndefined();
      const todo = yield* todos.create(project, { title: "Build design", description: "" });
      yield* memory.moveTopic(id, { _tag: "Todo", id: todo.id, chatId });
      expect((yield* memory.discussionSubjects(chatId, [id])).existing.has(id)).toBe(false);
    }),
  ),
);

it.effect("starts a session with every open to-do and the last discussed subjects", () =>
  withChat(
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const open = [];
      for (let index = 0; index < 25; index++)
        open.push(yield* todos.create(project, { title: `Open ${index}`, description: "Long" }));
      const [first] = open;
      if (!first) throw new Error("Expected a to-do");
      yield* chatMemory.rememberUserMessage(scope, {
        ...message("t1", 10),
        subject: { _tag: "Todo", id: first.id, chatId },
      });
      yield* todos.update(project, { id: first.id, expectedRevision: 0, state: "done" });
      for (let index = 0; index < 25; index++)
        yield* memory.save([
          {
            ...scope,
            ...message(`n${index}`, 100 + index),
            key: `n${index}`,
            role: "user",
            subject: { _tag: "NewTopic", title: `Topic ${index}` },
          },
        ]);
      const { openTodos, recent } = yield* chatMemory.baselineSubjects(scope);
      expect(openTodos).toHaveLength(24);
      expect(openTodos.every((todo) => !("lastDiscussedAt" in todo))).toBe(true);
      expect(recent).toHaveLength(chatMemory.RECENT_SUBJECTS);
      expect(recent[0]).toMatchObject({ title: "Topic 24", kind: "topic" });
      const [done] = yield* memory
        .subjects([first.id])
        .pipe(Effect.flatMap(chatMemory.describeSubjects));
      expect(done).toMatchObject({ title: "Open 0", state: "done", lastDiscussedAt: 10 });
    }),
  ),
);

it.effect(
  "finds a project's to-do from Cake Chat, but not another list's from a Project Chat",
  () =>
    withChat(
      Effect.gen(function* () {
        const own = yield* todos.create(project, { title: "Project work", description: "" });
        const global = yield* todos.create(CAKE_CHAT_SESSION_ID, {
          title: "Global work",
          description: "",
        });
        expect(yield* chatMemory.todoTarget(CAKE_CHAT_SESSION_ID, own.id)).toMatchObject({
          chatId,
        });
        expect(yield* chatMemory.todoTarget(CAKE_CHAT_SESSION_ID, global.id)).toMatchObject({
          chatId: CAKE_CHAT_SESSION_ID,
        });
        expect(yield* chatMemory.todoTarget(chatId, global.id)).toBeUndefined();
      }),
    ),
);
