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
import { subjectDialogue } from "../../../src/domain/project-sessions/subjectSessions";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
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
          const visit = yield* subjectDialogue(
            project,
            { chatId: chat.chatId, subjectId, mode: "continue" },
            ["original-continue"],
            () => "native handoff",
          );
          const history = yield* visit(2000);
          expect(history.match(/Choose tiles/g)).toHaveLength(1);
          expect(history).toMatch(/question start"\nuser: "Choose tiles"\nnative handoff$/);
        }).pipe(
          Effect.provide(
            makeSessionFamilyStorageLive(join(directory, "family.json")).pipe(
              Layer.provideMerge(
                Layer.mock(ProjectAccess, { isAllowed: () => Effect.succeed(true) }),
              ),
            ),
          ),
        );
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

it.effect(
  "reads only a bounded newest subject excerpt at turn admission and leaves originals intact",
  () =>
    withPermanentChats(
      Effect.gen(function* () {
        const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const memory = yield* ChatMemoryStorage;
        const subjectId = "topic-long";
        const subject = { chatId: chat.chatId, subjectId, mode: "focus" as const };
        yield* ask(chat, "start", 1, { subject: topicNamed("long") });
        const save = (key: string, text: string, createdAt: number) => ({
          chatId: chat.chatId,
          sourceSessionId: "session",
          key,
          createdAt,
          text,
          role: "user" as const,
          subject: { _tag: "Topic" as const, id: subjectId },
        });
        yield* memory.save(
          Array.from({ length: 400 }, (_, i) =>
            save("row-" + i, `record-${i}: ` + "x".repeat(600), i + 2),
          ),
        );
        const reads: number[] = [];
        let allowed = true;
        yield* Effect.gen(function* () {
          const render = yield* subjectDialogue(project, subject, ["live"]);
          expect(reads).toHaveLength(0);
          const small = yield* render(1400);
          expect(small.length).toBeLessThanOrEqual(1400);
          expect(small).toMatch(/record-398:.*\nuser: "record-399:/);
          expect(small).not.toContain("record-396:");
          expect(small).toContain("memory.read {subjectId");
          expect(yield* render(1400)).toBe(small);
          expect(reads).toHaveLength(1);

          const fallback = yield* render();
          expect(fallback.length).toBeLessThanOrEqual(16_000);
          expect(fallback).toContain("record-399:");
          expect(fallback).not.toContain("record-350:");
          expect(reads.splice(0)).toHaveLength(3);
          for (const invalid of [Infinity, NaN, -1, 0])
            expect(yield* render(invalid)).toBe(fallback);
          expect(reads).toHaveLength(0);
          const full = yield* render(10_000_000);
          expect(full.length).toBeLessThanOrEqual(128_000);
          expect(full).not.toContain("record-0:");
          expect(reads.splice(0)).toHaveLength(13);
          const excluded = yield* subjectDialogue(project, subject, ["session"], () => "native");
          expect(yield* excluded(500)).not.toContain("record-");
          expect(reads.splice(0)).toHaveLength(16);

          const huge = "latest <tag> " + "🔥".repeat(150_000);
          yield* memory.save([save("huge", huge, 500)]);
          const visit = yield* subjectDialogue(
            project,
            { ...subject, mode: "continue" },
            ["live"],
            () => "handoff",
          );
          const cut = yield* visit(900);
          expect(cut.length).toBeLessThanOrEqual(900);
          expect(cut).toContain("latest \\u003ctag\\u003e");
          expect(cut).toMatch(/…"\nhandoff$/);
          expect(cut).not.toContain("record-");
          expect(reads).toHaveLength(1);
          expect(reads.at(-1)).toBeLessThan(1800);
          expect((yield* memory.subjectMessages({ subjectId, limit: 1 })).messages[0]?.text).toBe(
            huge,
          );
          expect(yield* visit(100)).toBe("handoff");
          expect(reads).toHaveLength(1);
          allowed = false;
          expect((yield* Effect.flip(visit(800))).message).toMatch(/not available/);
          expect(reads).toHaveLength(1);
        }).pipe(
          Effect.provideService(ChatMemoryStorage, {
            ...memory,
            subjectMessages: (query) =>
              memory.subjectMessages(query).pipe(
                Effect.tap((page) =>
                  Effect.sync(() => {
                    reads.push(Math.max(...page.messages.map((m) => m.text.length)));
                  }),
                ),
              ),
          }),
          Effect.provide(
            Layer.mock(ProjectAccess, { isAllowed: () => Effect.sync(() => allowed) }).pipe(
              Layer.provideMerge(makeSessionFamilyStorageLive(join(directory, "family.json"))),
            ),
          ),
        );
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
