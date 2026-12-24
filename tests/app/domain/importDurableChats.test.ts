import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { upsertProject } from "../../../src/domain/application/application";
import {
  projectChatSessionId,
  projectLocation,
} from "../../../src/domain/cake-chats/cakeChatLocations";
import {
  durableSourceId,
  importDurableChats,
} from "../../../src/domain/cake-chats/importDurableChats";
import { DurableChatImports } from "../../../src/services/cake-chats/DurableChatImports";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../src/services/storage/ChatMemoryStorage";
import { assistant, user, writeDurableChat } from "../../helpers/durableChatDatabase";

const project = "/project";
const chatId = projectChatSessionId(project);
const day = (date: number, hour = 12) => new Date(2026, 9, date, hour).getTime();

const withOldChats = <A, E>(
  use: (location: {
    workingDirectory: string;
    sessionDirectory: string;
  }) => Effect.Effect<A, E, ApplicationState | ChatMemoryStorage | DurableChatImports>,
) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "cake-durable-import-"))),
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
    const location = {
      workingDirectory: directory,
      sessionDirectory: join(directory, "global-chat"),
    };
    return yield* upsertProject(project, "Project").pipe(
      Effect.andThen(use(location)),
      Effect.provide(
        Layer.mergeAll(
          application,
          DurableChatImports.layer,
          makeChatMemoryStorageLive(join(directory, "state")),
        ),
      ),
    );
  }).pipe(Effect.scoped);

it.effect("files old dialogue under its to-dos and topics, once", () =>
  withOldChats((global) =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
      yield* Effect.promise(() =>
        writeDurableChat(
          projectLocation(global, project).sessionDirectory,
          {
            2: user("before labels", day(1)),
            3: assistant("an early answer", day(1)),
            10: user("fix it\n\nreminder", day(2), {
              internal: {
                _tag: "UserWithReminders",
                text: "fix it\n\nreminder",
                notices: [],
                userText: "fix it",
              },
            }),
            11: assistant("looking", day(2), "toolUse"),
            12: assistant('<cake-todo>{"turnId":"t","todoId":null}</cake-todo>fixed', day(2)),
            13: user("worker is done", day(2), { subagentReport: {} }),
            14: assistant("the worker agrees", day(2)),
            20: user("about sounds", day(3)),
            21: user("and volume", day(3)),
            22: user("a deleted to-do", day(3)),
            23: user("", day(3), { imageNames: ["shot.png"] }),
            24: "{}",
            25: {
              kind: "cake.side-chat-import/v1",
              data: {
                messages: [
                  { sourceEntryId: "7", role: "user", timestamp: day(3), content: "merged words" },
                ],
              },
            },
          },
          [
            ["base", { inputs: {} }],
            ["delta", [["s", ["inputs", "10"], { todoId: null }]]],
            ["delta", [["s", ["inputs", "10", "todoId"], todo.id]]],
            [
              "delta",
              [
                ["s", ["recallTopics"], { "topic-20": { title: "Sounds", startedAt: 20 } }],
                ["s", ["recallTopics", "topic-21"], { title: "Untitled topic", startedAt: 21 }],
                ["s", ["recallTopics", "topic-21", "mergedInto"], "topic-20"],
                ["s", ["inputs", "20"], { todoId: null, recallTopic: "topic-20" }],
                ["s", ["inputs", "21"], { todoId: null, recallTopic: "topic-21" }],
                [
                  "s",
                  ["inputs", "22"],
                  { todoId: "9f4bc2bc-0f41-43a6-a25e-18eff85a146f", topicTitle: "Old idea" },
                ],
                ["s", ["inputs", "23"], { todoId: null, topicTitle: "Wrong" }],
                ["d", ["inputs", "23", "topicTitle"]],
              ],
            ],
          ],
        ),
      );
      yield* importDurableChats(global);
      // The next start of Cake.
      yield* importDurableChats(global).pipe(Effect.provide(DurableChatImports.layer));

      const subjects = yield* memory.recentSubjects({ chatId }, 20);
      const dialogue: Record<string, readonly string[]> = {};
      for (const subject of subjects)
        dialogue[subject.title ?? subject.id] = (yield* memory.subjectMessages({
          subjectId: subject.id,
          limit: 20,
        })).messages.map((message) => message.text);
      expect(dialogue).toEqual({
        "Old idea": ["a deleted to-do", "[Attached: shot.png]", "merged words"],
        Sounds: ["about sounds", "and volume"],
        [todo.id]: ["fix it", "fixed", "the worker agrees"],
        "Conversation on Oct 1, 2026": ["before labels", "an early answer"],
      });
      // Links to the old messages keep working, and a turn can still be filed elsewhere.
      const linked = yield* memory.message(chatId, "12");
      expect(linked).toMatchObject({ text: "fixed", createdAt: day(2) });
      expect(linked?.turnId).toBe((yield* memory.message(chatId, "10"))?.turnId);
      expect(yield* memory.sources({ chatId })).toMatchObject([
        { sessionId: durableSourceId(chatId), reason: "import", startedAt: day(1) },
      ]);
    }),
  ),
);

it.effect("skips a database that can't be read and still imports the others", () =>
  withOldChats((global) =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const { sessionDirectory } = projectLocation(global, project);
      yield* Effect.promise(async () => {
        await mkdir(global.sessionDirectory, { recursive: true });
        await writeFile(join(global.sessionDirectory, "coordinator.sqlite"), "damaged");
        await writeDurableChat(sessionDirectory, { 1: user("still here", day(1)) });
      });
      yield* importDurableChats(global);
      expect(yield* memory.sources({ chatId: CAKE_CHAT_SESSION_ID })).toEqual([]);
      expect(yield* memory.message(chatId, "1")).toMatchObject({ text: "still here" });
    }),
  ),
);

it.effect("holds up only those who need the chat, also when the first of them gives up", () =>
  Effect.gen(function* () {
    const imports = yield* DurableChatImports;
    const read = yield* Deferred.make<void>();
    let runs = 0;
    const slow = Effect.sync(() => {
      runs += 1;
    }).pipe(Effect.andThen(Deferred.await(read)));
    const first = yield* imports
      .once("slow", slow)
      .pipe(Effect.forkChild({ startImmediately: true }));
    const second = yield* imports
      .once("slow", slow)
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* imports.once("other", Effect.void);
    expect(second.pollUnsafe()).toBeUndefined();
    yield* Fiber.interrupt(first);
    expect(second.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(read, undefined);
    yield* Fiber.join(second);
    yield* imports.once("slow", slow);
    expect(runs).toBe(1);
  }).pipe(Effect.provide(DurableChatImports.layer)),
);
