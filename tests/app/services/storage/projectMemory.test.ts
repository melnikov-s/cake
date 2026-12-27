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
