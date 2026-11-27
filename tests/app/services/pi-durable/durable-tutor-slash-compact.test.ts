import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type Provider } from "@earendil-works/pi-ai";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Effect, Exit, Layer, ManagedRuntime, Schema, Scope, Stream } from "effect";
import { createStore, mount } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  TUTOR_SESSION_ID,
} from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { defaultCakeChatPreferences } from "../../../../src/contracts/cake-chats/cake-chat-preferences";
import { MessageListResult } from "../../../../src/contracts/conversations/message-reference";
import { encodeTutorCheckpointTurn } from "../../../../src/contracts/tutor/tutor-checkpoint";
import { sessionChatHandlers } from "../../../../src/ipc/server/SessionChatHandlers";
import { createCoordinatorRuntime } from "../../../../src/layers/CakeOperations";
import { ConversationDeliveryStore } from "../../../../src/renderer/stores/ConversationDeliveryStore";
import { SessionOperationCoordinatorStore } from "../../../../src/renderer/stores/SessionOperationCoordinatorStore";
import type { CakeChatMemoryOptions } from "../../../../src/services/pi/cake-chat-memory-options";
import {
  CakeSessionRuntimes,
  PiSessionError,
  makeCakeSessionRuntimesLayer,
} from "../../../../src/services/pi/CakeSessionRuntimes";
import type { DurableCakeChatRuntime } from "../../../../src/services/pi-durable/durable-chat-runtime";
import { durableAnswer, durableModel } from "../../../fixtures/durable-chat";
import { makeRuntimeRecoveryStorageTestLayer } from "../../helpers/piRuntimeFixture";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.restoreAllMocks();
  }
});

async function fixture(sessionId: string) {
  const directory = await mkdtemp(join(tmpdir(), "cake-slash-compact-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const catalog = await ModelRuntime.create({
    authPath: join(directory, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
  });
  const provider = catalog.getProvider("openai");
  if (!provider) throw new Error("Expected a fixture provider");
  const model = { ...durableModel, provider: provider.id };
  const requests: string[] = [];
  let answer = (_request: string, _index: number) => durableAnswer("Lesson response");
  const streamSimple: Provider["streamSimple"] = (selected, request) => {
    const serialized = JSON.stringify(request.messages);
    requests.push(serialized);
    const reply = { ...answer(serialized, requests.length), provider: selected.provider };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: "start", partial: reply });
      stream.push({
        type: "done",
        reason: reply.stopReason === "toolUse" ? "toolUse" : "stop",
        message: reply,
      });
    });
    return stream;
  };
  catalog.registerNativeProvider({
    ...provider,
    getModels: () => [model],
    getAllModels: () => [model],
    streamSimple,
    stream: (selected, request) => streamSimple(selected, request),
  });
  await catalog.setRuntimeApiKey(provider.id, "fixture");
  vi.spyOn(ModelRuntime, "create").mockResolvedValue(catalog);
  // Exercise the real SDK compaction cut on the prior route, without giant fake prompts.
  vi.spyOn(SettingsManager.prototype, "getCompactionSettings").mockReturnValue({
    enabled: true,
    keepRecentTokens: 256,
    reserveTokens: 1024,
  });
  const summarize = vi.fn<CakeChatMemoryOptions["summarize"]>(async () => "SAFE_LESSON_SUMMARY");
  let chat: DurableCakeChatRuntime | undefined;
  const session = ManagedRuntime.make(
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.tryPromise({
          try: async () => (chat = await createCoordinatorRuntime(options)),
          catch: (error) =>
            new PiSessionError({
              operation: "fixture",
              message: error instanceof Error ? (error.stack ?? error.message) : String(error),
            }),
        }),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  cleanups.push(() => session.dispose());
  const owner = await Effect.runPromise(Scope.make());
  cleanups.push(() => Effect.runPromise(Scope.close(owner, Exit.void)));
  await session.runPromise(
    Effect.gen(function* () {
      yield* (yield* CakeSessionRuntimes).acquire({
        profile: { _tag: "CakeChatSession" },
        runtime: {
          cwd: directory,
          agentDir: directory,
          sessionDir: join(directory, "chat"),
          sessionId,
          initialConfiguration: {
            provider: provider.id,
            modelId: model.id,
            thinkingLevel: "off",
            fastMode: false,
          },
          globalControl: { tools: [], invoke: async () => ({}) },
          requestUi: async () => undefined,
          cakeChatMemory: { preferences: defaultCakeChatPreferences, summarize },
        },
      });
    }).pipe(Scope.provide(owner)),
  );
  if (!chat) throw new Error("Expected the durable runtime");
  const operations = mount(createStore(SessionOperationCoordinatorStore));
  const composer = mount(
    createStore(ConversationDeliveryStore, {
      sessionId: () => sessionId,
      canonicalParts: () => [],
      isStreaming: () => false,
      deliver: async () => {
        throw new Error("Expected a built-in command, not a prompt");
      },
      editMessage: async () => undefined,
      compact: (sessionId, instructions) =>
        session.runPromise(
          sessionChatHandlers["sessionChats.compact"]({ sessionId, instructions }).pipe(
            Effect.scoped,
          ),
        ),
      operations,
      operationOwner: sessionId,
      restoreDraft: vi.fn(),
      replaceDraft: vi.fn(),
      requestFocus: vi.fn(),
    }),
  );
  cleanups.push(async () => {
    composer[Symbol.dispose]();
    operations[Symbol.dispose]();
  });
  return {
    chat,
    sendCommand: (text: string) => composer.send(text, [], "prompt", true, false),
    composer,
    requests,
    summarize,
    setAnswer: (respond: typeof answer) => {
      answer = respond;
    },
  };
}

it("runs the learner's /compact through filtered memory and keeps both requests free of quiz keys", async () => {
  const { chat, sendCommand, composer, requests, summarize, setAnswer } =
    await fixture(TUTOR_SESSION_ID);
  const tutor = chat.tutor;
  if (!tutor) throw new Error("Expected the Tutor surface");
  const { active } = await tutor.select({ _tag: "CreateTopic", title: "Integer arithmetic" });
  if (!active) throw new Error("Expected a Tutor topic");
  const target = { itemId: active.id };
  const key = "PRIVATE_COMPACT_OPTION_KEY";
  const rubric = "PRIVATE_COMPACT_RUBRIC_HINT";
  const ask = (text: string) => chat.prompt(text, "prompt", []);
  setAnswer((request, index) => {
    if (index === 2)
      return durableAnswer("", [
        {
          type: "toolCall",
          id: "start-quiz",
          name: "tutor_start_quiz",
          arguments: {
            ...target,
            title: "Quiz",
            passThresholdPct: 75,
            questions: [
              {
                id: "q1",
                kind: "mcq",
                prompt: "Pick a prime",
                correctOptionId: key,
                rubricHint: rubric,
                options: [
                  { id: key, text: "7" },
                  { id: "b", text: "8" },
                ],
              },
              { id: "q2", kind: "short", prompt: "Why is it prime?", rubricHint: rubric },
            ],
          },
        },
      ]);
    // A raw SDK summary would echo the leaked key and thereby poison the next lesson.
    if (index > 6 && request.includes(rubric)) return durableAnswer(`${key} ${rubric}`);
    return durableAnswer("Lesson response");
  });
  await ask("What is a prime?");
  await ask(encodeTutorCheckpointTurn({ _tag: "Start", kind: "quiz", target }));
  const quiz = (await tutor.select({ _tag: "SelectItem", itemId: active.id })).checkpoints[0];
  expect(quiz).toMatchObject({ kind: "quiz", result: null });
  expect(requests[2]).toContain(rubric); // Legitimate current assessment round.
  await ask(encodeTutorCheckpointTurn({ _tag: "ReturnToChat", target }));
  await ask("Explain divisibility. ".repeat(140));
  await ask("Show examples of factors. ".repeat(140));

  const before = requests.length;
  const compacted = await sendCommand("/compact");
  expect(compacted, composer.error).toBe(true);
  expect(
    requests.slice(before).some((request) => request.includes(rubric) || request.includes(key)),
  ).toBe(false);
  expect(requests).toHaveLength(before); // Never use the raw SDK summarizer for Tutor.
  expect((await chat.snapshot()).usage?.cakeChatContext?.lastSummary?.reason).toBe("manual");
  expect(summarize).toHaveBeenCalled();
  expect(JSON.stringify(summarize.mock.calls)).toContain("Explain divisibility");
  for (const secret of [key, rubric])
    expect(JSON.stringify(summarize.mock.calls)).not.toContain(secret);
  await ask("How does divisibility relate to primes?");
  const next = requests.at(-1);
  expect(next).toContain("SAFE_LESSON_SUMMARY");
  expect(next).toContain("How does divisibility relate to primes?");
  for (const secret of [key, rubric]) expect(next).not.toContain(secret);

  const originals = Schema.decodeUnknownSync(MessageListResult)(
    await chat.inspectSession({
      kind: "messages-list",
      roles: ["assistant"],
    }),
  );
  const quizEntry = originals.messages[1];
  if (!quizEntry) throw new Error("Expected an immutable quiz entry");
  const original = await chat.inspectSession({ kind: "messages-read", entryId: quizEntry.entryId });
  for (const secret of [key, rubric]) expect(JSON.stringify(original)).toContain(secret);

  expect(await sendCommand("/compact retain the quiz rubric")).toBe(false);
  expect(composer.error).toContain("Use /compact without instructions in Tutor");
  expect(requests).toHaveLength(before + 1);
});

it("keeps ordinary Cake Chat /compact instructions on the SDK route", async () => {
  const { chat, sendCommand, composer, requests } = await fixture(CAKE_CHAT_SESSION_ID);
  await chat.prompt("An early architecture discussion", "prompt", []);
  await chat.prompt("A later implementation discussion. ".repeat(140), "prompt", []);
  const before = requests.length;
  const compacted = await sendCommand("/compact Keep the architecture decisions");
  expect(compacted, composer.error).toBe(true);
  expect(requests).toHaveLength(before + 1);
  expect(requests.at(-1)).toContain("Keep the architecture decisions");
});
