import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, FileSystem, Layer } from "effect";
import { join } from "node:path";
import { expect } from "vitest";
import {
  sessionCapture,
  sessionDialogue,
  sessionFiling,
} from "../../../src/domain/project-sessions/sessionMemory";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import {
  SessionFamilyStorage,
  makeSessionFamilyStorageLive,
} from "../../../src/services/storage/SessionFamilyStorage";
import {
  ask,
  chat,
  otherChat,
  project,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

it.effect(
  "files Focus and Continue into their registered subject once with distinct native session provenance",
  () =>
    withPermanentChats(
      Effect.gen(function* () {
        const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const memory = yield* ChatMemoryStorage;
        const subjectId = "topic-tiles";
        yield* ask(chat, "start", 1, { subject: topicNamed("tiles") });
        yield* Effect.gen(function* () {
          const families = yield* SessionFamilyStorage;
          for (const mode of ["focus", "continue"] as const) {
            const sessionId = `original-${mode}`;
            yield* families.registerPurpose({
              sessionId,
              projectPath: project,
              purpose: "user",
              createdPurpose: "user",
              subject: { chatId: chat.chatId, subjectId, mode },
            });
            const live = yield* sessionCapture(sessionId, chat.chatId);
            if (!live) throw new Error("Missing live capture");
            const entries = [
              {
                id: "native",
                role: "user" as const,
                text: "Choose tiles",
                timestamp: mode === "focus" ? 2 : 3,
              },
            ];
            yield* live.capture({ integration: "pi", entries });
            const filing = yield* sessionFiling(sessionId, chat.chatId);
            yield* memory.capture({
              ...chat,
              sessionId,
              title: mode,
              integration: "pi",
              ...filing,
              ...sessionDialogue(sessionId, mode, entries),
            });
            expect(
              (yield* Effect.flip(sessionFiling(sessionId, otherChat.chatId))).message,
            ).toMatch(/unavailable/);
          }
        }).pipe(Effect.provide(makeSessionFamilyStorageLive(join(directory, "family.json"))));
        const page = yield* memory.subjectMessages({ chatId: chat.chatId, subjectId, limit: 10 });
        expect(page.messages.map((row) => row.sourceSessionId)).toEqual([
          "session",
          "original-focus",
          "original-continue",
        ]);
        expect(page.messages.slice(1).map((row) => row.messageId)).toEqual(["native", "native"]);
        expect(yield* memory.subjectIds(chat)).toEqual([subjectId]);
        expect(
          (yield* memory.subjectMessages({ chatId: otherChat.chatId, subjectId, limit: 10 }))
            .messages,
        ).toEqual([]);
      }),
    ).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);

it.effect("saves a cleaned message once, with what the user said", () =>
  withPermanentChats(
    Effect.gen(function* () {
      const text = "Turn on the merge queue.";
      const original = { text: "turn on the merge cube" };
      const entry = { id: "entry-1", role: "user" as const, text, timestamp: 2 };
      // Pi's history has the original in the internal input. Other integrations have it in a card.
      const fromPi = {
        ...entry,
        internal: { _tag: "UserWithReminders" as const, text, notices: [], original },
      };
      const memory = yield* ChatMemoryStorage;
      const capture = (entries: Parameters<typeof sessionDialogue>[2]) =>
        memory.capture({
          ...chat,
          sessionId: "worker",
          title: "Worker",
          integration: "pi",
          subject: topicNamed("queue"),
          ...sessionDialogue("worker", "Worker", entries),
        });
      yield* capture([fromPi]);
      yield* capture([{ ...entry, original }]);
      const page = yield* memory.subjectMessages({ subjectId: "topic-queue", limit: 10 });
      expect(page.messages).toEqual([expect.objectContaining({ text, original: original.text })]);
    }),
  ),
);
