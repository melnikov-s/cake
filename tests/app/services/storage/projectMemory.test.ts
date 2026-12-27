import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import {
  CHAT_MEMORY_DATABASE,
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
  type SessionCapture,
} from "../../../../src/services/storage/ChatMemoryStorage";

const scope = { chatId: "project-chat:a" };
const todo = "79d75e51-f388-4ae4-a781-55c87e70a552";
const batch: SessionCapture = {
  ...scope,
  title: "Cabinet",
  integration: "pi",
  sessionId: "worker",
  subject: { _tag: "Todo", ...scope, id: todo },
  messages: [
    { messageId: "request", role: "user", createdAt: 1, text: "Teak" },
    { messageId: "reply", role: "assistant", createdAt: 2, text: "Teak" },
  ],
  health: { checkpoint: "100", fingerprint: "abcd", status: "verified" },
};
it.effect(
  "a later canonical delivery keeps the issued dialogue ID, native link and memberships across replay and deletion",
  () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const linked = "194d528f-21ac-43cd-b93a-802bd34b5dd3";
      const later = "d33cffc7-cb6b-469f-a088-f37f4a922f6f";
      const delivered = {
        ...scope,
        key: "delivered",
        direction: "received" as const,
        agent: "cake://session/worker",
        agentTitle: "Cabinet",
        text: "Teak",
        createdAt: 3,
        sourceSessionId: "parent",
        ref: "cake://session/worker?message=reply",
        otherwise: { _tag: "Todo" as const, ...scope, id: todo },
      };
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.startSource({
            ...scope,
            sessionId: "parent",
            integration: "pi",
            startedAt: 0,
            reason: "first",
          });
          yield* m.capture(batch);
          yield* m.link(scope, "m2", linked, scope.chatId);
          expect(yield* m.dialogueMessage(2)).toMatchObject({ messageId: "reply" });
          yield* m.saveAgentMessages([delivered]);
        }),
      );
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.capture(batch);
          yield* m.saveAgentMessages([delivered, { ...delivered, key: "other-delivery" }]);
          expect(yield* m.dialogueMessage(2, undefined, scope.chatId)).toMatchObject({
            id: 2,
            messageId: "reply",
            text: "Teak",
            createdAt: 2,
            sourceSessionId: "worker",
          });
          expect(yield* m.dialogueMessage(2, undefined, "other")).toBeUndefined();
          expect(yield* m.related(scope, "m2")).toEqual(expect.arrayContaining([todo, linked]));
          yield* m.link(scope, "m2", later, scope.chatId);
          expect(yield* m.related(scope, "a1")).toContain(later);
          const history = yield* m.subjectRecords({
            projectChatId: scope.chatId,
            subjectId: todo,
            limit: 10,
          });
          expect(history.records.map((r) => r._tag)).toEqual(["Dialogue", "Agent"]);
          yield* m.deleteTodo(scope.chatId, todo, true, "Cabinet");
          expect(yield* m.dialogueMessage(2)).toMatchObject({ text: "Teak" });
          yield* m.deleteTodo(scope.chatId, linked, true, "Linked");
          yield* m.deleteTodo(scope.chatId, later, true, "Later");
          yield* m.saveAgentMessages([{ ...delivered, key: "after-erase" }]);
          expect(yield* m.dialogueMessage(2)).toBeUndefined();
          expect(yield* m.agentMessage(1)).toBeUndefined();
          expect(yield* m.textsContaining("Teak")).toEqual([]);
        }),
      );
    }),
);
it.effect(
  "a report arriving first is filled from native history once and cannot return under another delivery key after erasure",
  () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const delivered = {
        ...scope,
        key: "first",
        direction: "received" as const,
        agent: "cake://session/worker",
        agentTitle: "Cabinet",
        text: "Te…",
        missing: "summary" as const,
        createdAt: 3,
        sourceSessionId: "parent",
        ref: "cake://session/worker?message=reply",
        otherwise: { _tag: "Todo" as const, ...scope, id: todo },
      };
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.startSource({
            ...scope,
            sessionId: "parent",
            integration: "pi",
            startedAt: 0,
            reason: "first",
          });
          yield* m.saveAgentMessages([delivered, { ...delivered, key: "repeat" }]);
          yield* m.capture(batch);
          expect(yield* m.agentMessage(1)).toMatchObject({ text: "Teak" });
          expect(yield* m.agentMessage(2)).toBeUndefined();
          expect(yield* m.textsContaining("Teak")).toHaveLength(2);
          yield* m.deleteTodo(scope.chatId, todo, true, "Cabinet");
        }),
      );
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.saveAgentMessages([{ ...delivered, key: "after-erase" }]);
          yield* m.capture({ ...batch, subject: { _tag: "NewTopic", title: "Other" } });
          expect(yield* m.textsContaining("Te")).toEqual([]);
        }),
      );
    }),
);
const directory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "project-memory-"))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);
const run = <E>(
  path: string,
  fn: (storage: ChatMemoryStorage["Service"]) => Effect.Effect<void, E>,
) => Effect.flatMap(ChatMemoryStorage, fn).pipe(Effect.provide(makeChatMemoryStorageLive(path)));
it.effect(
  "rolls back dialogue and cursor together on a failed checkpoint; restart replays the same entries once",
  () =>
    Effect.gen(function* () {
      const path = yield* directory;
      yield* run(path, (m) =>
        m.capture({
          ...batch,
          messages: [],
          health: { checkpoint: "0", fingerprint: "", status: "unknown" },
        }),
      );
      const sql = (command: string) => {
        const db = new DatabaseSync(join(path, CHAT_MEMORY_DATABASE));
        try {
          db.exec(command);
        } finally {
          db.close();
        }
      };
      sql(
        "CREATE TRIGGER crash BEFORE UPDATE OF checkpoint ON project_sources BEGIN SELECT RAISE(ABORT,'simulated crash'); END;",
      );
      yield* run(path, (m) =>
        Effect.gen(function* () {
          expect((yield* Effect.flip(m.capture(batch))).message).toContain("simulated crash");
        }),
      );
      sql("DROP TRIGGER crash");
      yield* run(path, (m) =>
        Effect.gen(function* () {
          expect(yield* m.health(scope)).toMatchObject([{ checkpoint: "0" }]);
          expect(yield* m.sourceMessages("worker")).toHaveLength(0);
          yield* m.capture(batch);
        }),
      );
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.capture(batch);
          expect(yield* m.health(scope)).toMatchObject([batch.health]);
          expect((yield* m.sourceMessages("worker")).map((x) => x.id)).toEqual([1, 2]);
          expect(yield* m.sourceIds()).toEqual([]);
        }),
      );
    }),
);
it.effect(
  "deletion before discovery suppresses old delegated entries, not future turns or independent sessions",
  () =>
    Effect.gen(function* () {
      const path = yield* directory;
      yield* TestClock.adjust("1 second");
      yield* run(path, (m) => m.deleteTodo(scope.chatId, todo, true, "Cabinet", ["worker"]));
      yield* run(path, (m) =>
        Effect.gen(function* () {
          const source = {
            ...scope,
            title: "worker",
            integration: "pi",
            sessionId: "worker",
            messages: [
              ...batch.messages,
              { role: "user" as const, messageId: "new", text: "Future turn", createdAt: 2000 },
            ],
          };
          yield* m.capture(source);
          yield* m.capture(source);
          expect((yield* m.sourceMessages("worker")).map((row) => row.text)).toEqual([
            "Future turn",
          ]);
          yield* m.capture({ ...source, sessionId: "independent", messages: batch.messages });
          expect(yield* m.sourceMessages("independent")).toHaveLength(2);
        }),
      );
    }),
);

it.effect(
  "retired sources cannot replay; erased IDs never alias a later record or another project",
  () =>
    Effect.gen(function* () {
      const path = yield* directory;
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.capture(batch);
          expect(yield* m.dialogueMessage(1, undefined, "elsewhere")).toBeUndefined();
          yield* m.deleteTodo(scope.chatId, todo, true, "Cabinet");
        }),
      );
      yield* run(path, (m) =>
        Effect.gen(function* () {
          yield* m.capture(batch);
          yield* m.capture({
            ...scope,
            sessionId: "worker",
            integration: "pi",
            title: "Cabinet",
            messages: batch.messages,
          });
          expect(yield* m.sourceMessages("worker")).toEqual([]);
          yield* m.capture({
            ...scope,
            sessionId: "other",
            integration: "pi",
            title: "Cabinet",
            messages: batch.messages,
          });
          expect((yield* m.sourceMessages("other")).map((m) => m.id)).toEqual([3, 4]);
          expect(yield* m.dialogueMessage(2)).toBeUndefined();
          expect(yield* m.search({ scope, query: "Teak", limit: 5 })).toHaveLength(2);
        }),
      );
    }),
);
