import { expectPiProjection } from "../helpers/expectPiProjection";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { LiveDoc, ROOT_CONVERSATION_ID, defineDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import * as projectCutover from "../../src/services/pi-durable/durable-project-memory-cutover";
import { MEMORY_SUMMARY_ATTEMPTS } from "../../src/contracts/cake-chats/memory-blocker";
import { durableArchiveRecallInstructions } from "../../src/services/pi-durable/durable-archive-recall";
import { backendAgentTools } from "../../src/contracts/application/backend-agent-tools";
import type { PiTurnResult } from "../../src/contracts/pi/turn-result-data";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import {
  configureCakeSessionRuntime,
  createCoordinatorRuntime,
} from "../../src/layers/CakeOperations";
import type { CakeSessionRuntimeSetup } from "../../src/services/integrations/CakeSessionRuntimes";
import { ContextInspection } from "../../src/contracts/conversations/context-inspection";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  decodeProjectTopicBrowse,
  topicOriginalPageChars,
  type ProjectTopicBrowseRequest,
} from "../../src/contracts/cake-chats/project-topic-browse";
import { openProjectTopicIndex } from "../../src/services/pi-durable/project-topic-index";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Deferred, Effect, Layer, ManagedRuntime, Stream } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { makePiSettingsLive } from "../../src/services/pi/live/PiSettingsLive";
import {
  makeRuntimeRecoveryStorageTestLayer,
  options as runtimeOptions,
} from "../app/helpers/piRuntimeFixture";
import { makeCakeSessionRuntimesLayer } from "../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../src/services/integrations/CakeSessionRuntimes";
import { piSettingsHandlers } from "../../src/ipc/server/PiSettingsHandlers";
import { makeTaskInputStorageLive } from "../../src/services/storage/TaskInputStorageLive";
import { TaskInputStorage } from "../../src/services/storage/TaskInputStorage";
import { Schema } from "effect";
import {
  MessageListResult,
  MessageReadResult,
  messageReference,
} from "../../src/contracts/conversations/message-reference";
import { makeAttachmentReferenceControl } from "../../src/domain/conversations/attachmentReferences";
import { prepareTaskInputs } from "../../src/domain/conversations/taskInputs";
import { getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { readTopicDialogue } from "../../src/services/pi/PiMessageHistory";
import { estimateTextTokens } from "@earendil-works/pi-durable-ai/utils/estimate";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import {
  createAssistantMessageEventStream,
  type Provider,
  type Context,
} from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import {
  CakeChatDurable,
  makeCakeChatDurableLive,
} from "../../src/services/pi-durable/CakeChatDurable";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import type {
  CakeSessionRuntime,
  CakeSessionRuntimeEvent,
} from "../../src/services/pi/runtime/cake-session-runtime";
import type {
  ConversationSnapshot,
  SessionUsage,
} from "../../src/contracts/conversations/session-contract";
import { MemorySummaryError } from "../../src/services/opt-memory/memory-work";
import { durableAnswer, durableModel } from "../fixtures/durable-chat";
import { TurnDetachedError } from "../../src/services/pi/runtime/RuntimeTurnCompletion";
import * as pendingReports from "../../src/domain/conversations/pendingReports";
import { PendingReportAcknowledge } from "../../src/contracts/conversations/pending-report";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import { toJsonValue } from "../../src/utils/to-json-value";
import { passiveNoticeContext } from "../../src/contracts/conversations/passive-notice";
import type { InternalInput } from "../../src/contracts/conversations/internal-input";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import * as durableChatEngine from "../../src/services/pi-durable/durable-chat-engine";
import * as durableChatHistory from "../../src/services/pi-durable/durable-chat-history";
import { TaskAttributionDoc } from "../../src/services/pi-durable/durable-task-attribution";
import type { AssistantMessage } from "@earendil-works/pi-ai";

it("keeps a zero-preset Cake Chat usable for setup without sending to the available catalog model", async () => {
  const h = await fixture();
  let catalog: ReturnType<NonNullable<CakeSessionRuntimeSetup["modelPresets"]>> = { presets: [] };
  const { runtime } = await h.open(undefined, undefined, { modelPresets: () => catalog });
  expect((await runtime.snapshot()).model).toBeUndefined();
  await expect(runtime.prompt("Do not send", "prompt", [])).rejects.toThrow(
    /create a preset in Settings/i,
  );
  expect(h.requests).toHaveLength(0);

  const preset = {
    id: ids.first,
    name: "First preset",
    provider: "openai",
    modelId: "switched",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  catalog = { presets: [preset], defaultPresetId: preset.id };
  await runtime.prompt("Use the first preset", "prompt", []);
  expect(h.selectedModels).toEqual(["switched"]);
  expect((await runtime.snapshot()).preset?.id).toBe(preset.id);
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/coordinator")])(
  "uses only local Pi presets for permanent chat %s, even across a colliding default and restart",
  async (sessionId) => {
    const h = await fixture();
    const local = {
      id: ids.first,
      name: "Local",
      provider: "openai",
      modelId: "fixture",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const plugin = {
      ...local,
      id: ids.second,
      name: "Plugin",
      integration: "missing",
      modelId: "switched",
    };
    const modelPresets = () => ({ presets: [plugin, local], defaultPresetId: plugin.id });
    const first = await h.open(undefined, undefined, { sessionId, modelPresets });
    expect(await first.runtime.snapshot()).toMatchObject({
      model: { id: "fixture" },
      preset: { id: local.id },
    });
    await expect(first.runtime.applyConfiguration(plugin)).rejects.toThrow(/local Pi Durable/);
    await expect(
      first.runtime.applyConfiguration({ ...local, preset: { id: plugin.id } }),
    ).rejects.toThrow(/local Pi Durable/);
    await first.runtime.prompt("Stay on Pi", "prompt", []);
    await first.close();
    const resumed = await h.open(undefined, undefined, { sessionId, modelPresets });
    expect(await resumed.runtime.snapshot()).toMatchObject({
      model: { id: "fixture" },
      preset: { id: local.id },
    });
    expect(h.selectedModels).toEqual(["fixture"]);
  },
);

it("says why a permanent chat has no model when only sessions can follow the default", async () => {
  const h = await fixture();
  const plugin = {
    id: ids.second,
    name: "Plugin",
    integration: "remote",
    provider: "openai",
    modelId: "fixture",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  const { runtime } = await h.open(undefined, undefined, {
    modelPresets: () => ({ presets: [plugin], defaultPresetId: plugin.id }),
  });
  await expect(runtime.prompt("Do not send", "prompt", [])).rejects.toThrow(
    /always run on Pi, and the default preset “Plugin” runs on remote/,
  );
  expect(h.requests).toHaveLength(0);
});

it("inherits the live local Pi model for summaries after its preset moves to a plugin", async () => {
  const f = await fixture();
  const local = {
    id: ids.first,
    name: "Local",
    provider: "openai",
    modelId: "fixture",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  let presets: ReturnType<NonNullable<CakeSessionRuntimeSetup["modelPresets"]>>["presets"] = [
    local,
  ];
  const { runtime } = await f.open(undefined, undefined, {
    modelPresets: () => ({ presets, defaultPresetId: local.id }),
  });
  expect((await runtime.snapshot()).preset?.id).toBe(local.id);
  presets = [{ ...local, integration: "scripted", promptFile: "/not-a-pi-prompt" }];
  expect((await runtime.snapshot()).preset).toBeUndefined();
  await runtime.prompt("REMEMBER_THIS ".repeat(125), "prompt", [], true, ids.first);
  await vi.waitFor(() => expect(f.summarize).toHaveBeenCalled());
  for (const [request] of f.summarize.mock.calls) {
    expect(request).toMatchObject({ caller: { provider: "openai", modelId: "fixture" } });
    expect(request).not.toHaveProperty("caller.preset.id");
  }
});

it("prefers an explicit Cake Chat launch and restores it without a configured default", async () => {
  const h = await fixture();
  const one = await h.open(undefined, undefined, {
    initialConfiguration: {
      provider: "openai",
      modelId: "switched",
      thinkingLevel: "off",
      fastMode: false,
    },
  });
  expect((await one.runtime.snapshot()).model?.id).toBe("switched");
  await one.close();
  const two = await h.open(undefined, undefined, { modelPresets: () => ({ presets: [] }) });
  expect((await two.runtime.snapshot()).model?.id).toBe("switched");
  await two.runtime.prompt("Resume with saved model", "prompt", []);
  expect(h.selectedModels).toEqual(["switched"]);
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/retired-provider")])(
  "keeps historic Antigravity originals visible and requires an explicit model switch in %s",
  async (sessionId) => {
    const h = await fixture();
    const openEngine = durableChatEngine.openDurableChatEngine;
    const opened = Promise.withResolvers<Awaited<ReturnType<typeof openEngine>>>();
    vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementationOnce(async (options) => {
      const engine = await openEngine(options);
      opened.resolve(engine);
      return engine;
    });
    const preset = {
      id: ids.first,
      name: "Retired preset",
      provider: "antigravity",
      modelId: "saved-variant",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const first = await h.open(undefined, undefined, {
      sessionId,
      modelPresets: () => ({ presets: [preset], defaultPresetId: preset.id }),
    });
    const { root } = await opened.promise;
    let replyEntryId = "";
    await root.commit(async (tx) => {
      const timestamp = Date.now();
      await tx.appendEntry(root.id, {
        kind: "cake.antigravity.user/v1",
        data: { markdown: true },
        model: [{ role: "user", content: "Original question", timestamp }],
      });
      const reply = await tx.appendEntry(root.id, {
        kind: "cake.antigravity.reply/v1",
        data: {
          id: crypto.randomUUID(),
          sessionId,
          cwd: h.directory,
          scope: "project-chat",
          status: "new",
          segments: ["text"],
        },
        model: [
          {
            role: "user",
            timestamp,
            content: [
              { type: "text", text: "[External assistant context]" },
              { type: "text", text: "Historic reply" },
            ],
          },
        ],
      });
      replyEntryId = String(reply.id);
    }, BACKGROUND_CONTEXT);
    await first.close();

    const { runtime } = await h.open(undefined, undefined, { sessionId });
    const snapshot = await runtime.snapshot();
    expect(snapshot.model).toMatchObject({
      provider: "antigravity",
      id: "saved-variant",
      name: "Antigravity (removed)",
    });
    expect(snapshot.parts).toContainEqual(
      expect.objectContaining({ text: "Historic reply", role: "assistant", entryId: replyEntryId }),
    );
    await expect(runtime.prompt("Do not reroute", "prompt", [])).rejects.toThrow(
      /choose another model/i,
    );
    expect(h.requests).toHaveLength(0);
    await runtime.applyConfiguration({
      provider: "openai",
      modelId: "switched",
      thinkingLevel: "off",
      fastMode: false,
    });
    await runtime.prompt("Continue on Pi", "prompt", []);
    expect(h.selectedModels).toEqual(["switched"]);
    expect(JSON.stringify(h.requests[0])).toContain("Historic reply");
    expect((await runtime.snapshot()).parts).toContainEqual(
      expect.objectContaining({ text: "Original question", role: "user" }),
    );
  },
);

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const ids = {
  first: "00000000-0000-4000-8000-000000000001",
  second: "00000000-0000-4000-8000-000000000002",
  third: "00000000-0000-4000-8000-000000000003",
};
async function fixture(requestBody?: (requestNumber: number) => { marker: string; data: string }) {
  const directory = await mkdtemp(join(tmpdir(), "cake-durable-live-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const agentDir = join(directory, "agent");
  const sessionDir = join(directory, "global-chat");
  await mkdir(agentDir, { recursive: true });
  const legacy = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models-store.json"),
  });
  const provider = legacy.getProvider("openai");
  if (!provider) throw new Error("Missing fixture provider");
  const model = { ...durableModel, provider: "openai" };
  const requests: Context[] = [];
  const selectedModels: string[] = [];
  const keys: Array<string | undefined> = [];
  const providerSessions: Array<string | undefined> = [];
  const started = Deferred.makeUnsafe<void>();
  let hold = false;
  let cached = false;
  const finishes: Array<() => void> = [];
  let answer: (index: number) => ReturnType<typeof durableAnswer> = () => durableAnswer("Done");
  let respond:
    | ((
        stream: ReturnType<typeof createAssistantMessageEventStream>,
        message: AssistantMessage,
      ) => void)
    | undefined;
  const streamSimple: Provider["streamSimple"] = (selected, request, options) => {
    requests.push(structuredClone(request));
    selectedModels.push(selected.id);
    keys.push(options?.apiKey);
    providerSessions.push(options?.sessionId);
    const stream = createAssistantMessageEventStream();
    const message = {
      ...answer(requests.length),
      api: selected.api,
      provider: selected.provider,
      model: selected.id,
      timestamp: Date.now(),
    };
    if (cached)
      message.usage = { ...message.usage, input: 12_000, cacheRead: 8_000, totalTokens: 20_000 };
    const finish = () => {
      if (message.stopReason === "error")
        stream.push({ type: "error", reason: "error", error: message });
      else
        stream.push({
          type: "done",
          reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
          message,
        });
    };
    finishes.push(finish);
    stream.push({ type: "start", partial: message });
    Effect.runSync(Deferred.succeed(started, undefined));
    if (respond) respond(stream, message);
    else if (hold)
      options?.signal?.addEventListener(
        "abort",
        () =>
          stream.push({
            type: "error",
            reason: "aborted",
            error: { ...message, stopReason: "aborted" },
          }),
        { once: true },
      );
    else if (requestBody) {
      const payload = requestBody(requests.length);
      void Promise.resolve(options?.onPayload?.(payload, selected)).then(finish);
    } else queueMicrotask(finish);
    return stream;
  };
  legacy.registerNativeProvider({
    ...provider,
    getModels: () => [model, { ...model, id: "switched", name: "Switched" }],
    getAllModels: () => [model, { ...model, id: "switched", name: "Switched" }],
    streamSimple,
    stream: (selected, request, options) =>
      streamSimple(selected, request, { signal: options?.signal, apiKey: options?.apiKey }),
  });
  await legacy.setRuntimeApiKey("openai", "fixture-key");
  vi.spyOn(ModelRuntime, "create").mockResolvedValue(legacy);
  const serviceRuntime = ManagedRuntime.make(
    makeCakeChatDurableLive(createCoordinatorRuntime, configureCakeSessionRuntime),
  );
  cleanup.push(() => serviceRuntime.dispose());
  const service = await serviceRuntime.runPromise(CakeChatDurable);
  const summarize = vi.fn<(input: { signal: AbortSignal }) => Promise<string>>(
    async () => "talk: exact original details remain available through zoom",
  );
  const snapshots: ConversationSnapshot[] = [];
  const results: PiTurnResult[] = [];
  const watchers = new Set<(snapshot: ConversationSnapshot) => void>();
  const usageWatchers = new Set<(usage: SessionUsage) => void>();
  const waitUsage = async (
    runtime: CakeSessionRuntime,
    predicate: (usage: SessionUsage) => boolean,
  ) => {
    const found = Promise.withResolvers<SessionUsage>();
    const listener = (usage: SessionUsage) => {
      if (predicate(usage)) found.resolve(usage);
    };
    usageWatchers.add(listener);
    try {
      const initial = (await runtime.snapshot()).usage;
      if (initial) listener(initial);
      return await found.promise;
    } finally {
      usageWatchers.delete(listener);
    }
  };
  const waitSnapshot = async (
    runtime: CakeSessionRuntime,
    predicate: (snapshot: ConversationSnapshot) => boolean,
  ) => {
    const found = Deferred.makeUnsafe<ConversationSnapshot>();
    const listener = (snapshot: ConversationSnapshot) => {
      if (predicate(snapshot)) Effect.runSync(Deferred.succeed(found, snapshot));
    };
    watchers.add(listener);
    try {
      listener(await runtime.snapshot());
      return await Effect.runPromise(Deferred.await(found));
    } finally {
      watchers.delete(listener);
    }
  };
  const open = async (
    globalControl?: CakeSessionRuntimeSetup["globalControl"],
    attachmentReferenceControl?: CakeSessionRuntimeSetup["attachmentReferenceControl"],
    scope?: Partial<
      Pick<
        CakeSessionRuntimeSetup,
        | "sessionId"
        | "sessionDir"
        | "additionalSystemPrompt"
        | "personalInstructions"
        | "modelPresets"
        | "initialConfiguration"
        | "utilityModel"
        | "cakeChatMemory"
        | "projectTopicSources"
      >
    >,
    onRuntimeEvent?: (event: CakeSessionRuntimeEvent) => void,
  ) => {
    const runtime = await serviceRuntime.runPromise(
      service.createRuntime({
        cwd: directory,
        agentDir,
        sessionDir,
        sessionId: CAKE_CHAT_SESSION_ID,
        ...scope,
        requestUi: async () => undefined,
        globalControl: globalControl ?? { tools: [], invoke: async () => ({}) },
        attachmentReferenceControl,
        modelPresets:
          scope?.modelPresets ??
          (() => ({
            presets: [
              {
                id: ids.first,
                name: "Fixture",
                provider: "openai",
                modelId: "fixture",
                thinkingLevel: "off",
                fastMode: false,
              },
            ],
            defaultPresetId: ids.first,
          })),
        projectChatPreferences:
          scope?.cakeChatMemory?.preferences ??
          (() => ({
            instructions: "Coordinate independent Project Sessions",
          })),
        cakeChatMemory: scope?.cakeChatMemory ?? {
          preferences: () => ({
            memoryViewBytes: 4_000,
            instructions: "Coordinate independent Project Sessions",
          }),
          summarize,
        },
        onTurnResult: (_turnId, result) => results.push(result),
        onEvent(event) {
          onRuntimeEvent?.(event);
          if (event.type === "snapshot") {
            snapshots.push(event.snapshot);
            for (const listener of watchers) listener(event.snapshot);
          }
          const usage =
            event.type === "snapshot"
              ? event.snapshot.usage
              : event.type === "usage-updated"
                ? event.usage
                : undefined;
          if (usage) for (const listener of usageWatchers) listener(usage);
        },
      }),
    );
    let closed = false;
    const close = async () => {
      if (!closed) {
        closed = true;
        await runtime.dispose();
      }
    };
    cleanup.push(close);
    return { runtime, close };
  };
  /** Opens a side-chat fork the way a Discussion Session sidecar acquisition does. */
  const openSideChat = async (
    sessionId: string,
    requestInterview?: CakeSessionRuntimeSetup["requestInterview"],
    globalControl?: CakeSessionRuntimeSetup["globalControl"],
  ) => {
    const events: ConversationSnapshot[] = [];
    const runtime = await serviceRuntime.runPromise(
      service.createSideChatRuntime({
        cwd: directory,
        agentDir,
        sessionDir: join(directory, "reviews", "side-chat"),
        directSessionDir: true,
        newSession: false,
        sessionId,
        globalControl,
        ...(requestInterview ? { allowBlockingUserInput: true, requestInterview } : null),
        requestUi: async () => undefined,
        onEvent(event) {
          if (event.type === "snapshot") events.push(event.snapshot);
        },
      }),
    );
    let closed = false;
    const close = async () => {
      if (!closed) {
        closed = true;
        await runtime.dispose();
      }
    };
    cleanup.push(close);
    return { runtime, close, events };
  };
  return {
    directory,
    agentDir,
    sessionDir,
    service,
    openSideChat,
    serviceRuntime,
    requests,
    selectedModels,
    keys,
    providerSessions,
    summarize,
    snapshots,
    results,
    waitSnapshot,
    waitUsage,
    started,
    finishes,
    open,
    warmCache: () => {
      cached = true;
    },
    hold: (value: boolean) => {
      hold = value;
    },
    answer: (value: typeof answer) => {
      answer = value;
    },
    respond: (value: typeof respond) => {
      respond = value;
    },
  };
}

it("retains Durable root and side-chat receipts across reopen without repeating admission or settlement", async () => {
  const f = await fixture();
  const chat = await f.open();
  await chat.runtime.prompt("Original question", "prompt", [], false, ids.first);
  const fork = await chat.runtime.fork(
    entryOf(await chat.runtime.snapshot(), "Original question"),
    "Discussion",
  );
  const side = await f.openSideChat(fork.sessionId);
  await side.runtime.prompt("Side question", "prompt", [], false, ids.second);
  await side.close();
  await chat.close();
  const reopened = await f.open();
  const discussion = await f.openSideChat(fork.sessionId);
  const callbacks: string[] = [];
  for (const [opened, turnId] of [
    // The root owns the shared storage; release its side chat first.
    [discussion, ids.second],
    [reopened, ids.first],
  ] as const) {
    const layer = makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: () => Effect.succeed({ ...opened.runtime, dispose: opened.close }),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));
    await Effect.runPromise(
      Effect.gen(function* () {
        const handle = yield* (yield* CakeSessionRuntimes).acquire({
          ...runtimeOptions({
            sessionId: opened.runtime.sessionId,
            globalControl: { tools: [], invoke: async () => ({}) },
          }),
          profile:
            opened === reopened ? { _tag: "CakeChatSession" } : { _tag: "DiscussionSession" },
          admitTurn: (_, accept) =>
            Effect.sync(() => {
              callbacks.push("admit");
            }).pipe(Effect.andThen(accept)),
          onTurnSettled: () =>
            Effect.sync(() => {
              callbacks.push("settle");
            }),
        });
        if (!handle.inputReceipt) return yield* Effect.die("Missing input receipts");
        expect(yield* handle.inputReceipt(turnId)).toBe("consumed");
        expect(
          yield* handle.submit({
            turnId,
            text: "retry",
            delivery: "prompt",
            attachments: [],
            markdown: false,
          }),
        ).toBe(turnId);
        expect(yield* handle.currentTurnIds()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  }
  expect(callbacks).toEqual([]);
  expect(f.requests).toHaveLength(2);
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/streaming")])(
  "constructs and publishes no historical rows for 14 generation deltas with 32 prior messages (%s)",
  async (sessionId) => {
    const openEngine = durableChatEngine.openDurableChatEngine;
    vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementation((options) =>
      openEngine({
        ...options,
        settings: { ...options.settings, progress: { partialIntervalMs: 1, persistWithinMs: 5 } },
      }),
    );
    const f = await fixture();
    const events: CakeSessionRuntimeEvent[] = [];
    let onPublication: ((event: CakeSessionRuntimeEvent) => void) | undefined;
    const { runtime } = await f.open(undefined, undefined, { sessionId }, (event) => {
      events.push(event);
      onPublication?.(event);
    });
    for (let i = 0; i < 16; i += 1) await runtime.prompt(`History ${i}`, "prompt", []);
    const historyIds = new Set((await runtime.snapshot()).parts.map((part) => part.id));
    expect(historyIds.size).toBe(32);
    let constructed = 0;
    const project = durableChatHistory.readDurableOriginalPage;
    vi.spyOn(durableChatHistory, "readDurableOriginalPage").mockImplementation(async (...args) => {
      const page = await project(...args);
      constructed += page.parts.filter((part) => historyIds.has(part.id)).length;
      return page;
    });
    f.answer(() => ({ ...durableAnswer(""), content: [] }));
    const provider = Promise.withResolvers<{
      stream: ReturnType<typeof createAssistantMessageEventStream>;
      message: AssistantMessage;
    }>();
    f.respond((stream, message) => provider.resolve({ stream, message }));
    const generation = runtime.prompt("New question", "prompt", []);
    const { stream, message } = await provider.promise;
    const live = (text: string) => ({
      ...message,
      content: [
        { type: "thinking" as const, thinking: "Consider the question" },
        { type: "text" as const, text },
      ],
    });
    const publishChunk = (text: string, delta: string) => {
      const published = Promise.withResolvers<CakeSessionRuntimeEvent>();
      onPublication = (event) => {
        const rows =
          event.type === "snapshot"
            ? event.snapshot.parts
            : event.type === "part-updated"
              ? [event.part]
              : [];
        if (
          rows.some(
            (part) => part.kind === "text" && part.status === "streaming" && part.text === text,
          )
        )
          published.resolve(event);
      };
      stream.push({ type: "text_delta", contentIndex: 1, delta, partial: live(text) });
      return published.promise;
    };
    stream.push({ type: "thinking_start", contentIndex: 0, partial: live("") });
    stream.push({
      type: "thinking_end",
      contentIndex: 0,
      content: "Consider the question",
      partial: live(""),
    });
    stream.push({ type: "text_start", contentIndex: 1, partial: live("") });
    const first = await publishChunk("Live ", "Live ");
    expect(first).toMatchObject({
      type: "snapshot",
      snapshot: {
        parts: expect.arrayContaining([
          expect.objectContaining({ kind: "reasoning", text: "Consider the question" }),
        ]),
      },
    });
    const setupRows = constructed;
    events.length = 0;
    let reply = "Live ";
    for (const character of "abcdefghijklmn") {
      reply += character;
      expect(await publishChunk(reply, character)).toMatchObject({ type: "part-updated" });
    }
    const duringGeneration = events.slice();
    expect(constructed - setupRows).toBe(0);
    expect(duringGeneration.filter((event) => event.type === "snapshot")).toHaveLength(0);
    expect(
      duringGeneration.filter(
        (event) => event.type === "part-updated" && event.part.kind === "text",
      ),
    ).toHaveLength(14);
    expect(
      duringGeneration.filter(
        (event) => event.type === "part-updated" && historyIds.has(event.part.id),
      ),
    ).toHaveLength(0);
    const reconnected = await runtime.snapshot();
    expect(reconnected.parts).toContainEqual(
      expect.objectContaining({ text: reply, status: "streaming" }),
    );
    expect(reconnected.parts.filter((part) => historyIds.has(part.id))).toHaveLength(32);
    expectPiProjection(reconnected);

    const finalText = `${reply} final`;
    stream.push({ type: "done", reason: "stop", message: live(finalText) });
    await generation;
    const settled = await f.waitSnapshot(runtime, (snapshot) => !snapshot.streaming);
    expect(settled.parts).toContainEqual(
      expect.objectContaining({ text: finalText, status: "complete" }),
    );
    expect(settled.parts.some((part) => part.kind === "text" && part.status === "streaming")).toBe(
      false,
    );
  },
);

it("does not return a pre-settlement Project Chat snapshot after slow advisory accounting", async () => {
  const delayedRead = new AsyncLocalStorage<boolean>();
  const accountingStarted = Promise.withResolvers<void>();
  const releaseAccounting = Promise.withResolvers<void>();
  const openEngine = durableChatEngine.openDurableChatEngine;
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementation(async (options) => {
    const engine = await openEngine(options);
    const contextStatus = engine.contextStatus;
    vi.spyOn(engine, "contextStatus").mockImplementation(async (model) => {
      if (delayedRead.getStore()) {
        accountingStarted.resolve();
        await releaseAccounting.promise;
      }
      return contextStatus(model);
    });
    return engine;
  });
  const f = await fixture();
  const { runtime } = await f.open(undefined, undefined, {
    sessionId: projectChatSessionId(f.directory),
  });
  f.hold(true);
  const reply = runtime.prompt("A completion report needs a reply", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const running = await runtime.snapshot();
  expect(running.streaming).toBe(true);

  const pending = delayedRead.run(true, () => runtime.snapshot());
  try {
    await accountingStarted.promise;
    const finish = f.finishes[0];
    if (!finish) throw new Error("Expected the held Project Chat reply");
    finish();
    await reply;
    const settled = await runtime.snapshot();
    expect(settled.streaming).toBe(false);
    expect(settled.parts).toContainEqual(
      expect.objectContaining({
        kind: "text",
        role: "assistant",
        text: "Done",
        status: "complete",
      }),
    );
  } finally {
    releaseAccounting.resolve();
  }
  const late = await pending;
  expect(late.streaming).toBe(false);
  expect(late.parts).toContainEqual(
    expect.objectContaining({ kind: "text", role: "assistant", text: "Done", status: "complete" }),
  );
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/formatting-project")])(
  "persists display-only message formatting in permanent chat and its native forks (%s)",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "formatting-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("# Authored heading", "prompt", [], true, ids.first);
    await chat.runtime.prompt("# Plain heading", "prompt", [], false, ids.second);
    const firstId = entryOf(await chat.runtime.snapshot(), "# Authored heading");
    const secondId = entryOf(await chat.runtime.snapshot(), "# Plain heading");
    const requests = structuredClone(f.requests);
    await chat.runtime.setUserMessageMarkdown(firstId, false);
    await chat.runtime.setUserMessageMarkdown(secondId, true);
    const formatted = (await chat.runtime.snapshot()).parts;
    expect(formatted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryId: firstId, renderAs: undefined }),
        expect.objectContaining({ entryId: secondId, renderAs: "markdown" }),
      ]),
    );
    expect((await chat.runtime.history?.(String(Number(secondId) - 1)))?.parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: firstId, renderAs: undefined })]),
    );
    expect(f.requests).toEqual(requests);
    expect(await chat.runtime.pendingMessages()).toEqual({ items: [] });
    await chat.close();

    const reopened = await f.open(undefined, undefined, scope);
    expect((await reopened.runtime.snapshot()).parts).toEqual(formatted);
    const fork = await reopened.runtime.fork(secondId, "Side chat");
    const side = await f.openSideChat(fork.sessionId);
    await side.runtime.prompt("# Side heading", "prompt", [], true, ids.first);
    const sideId = entryOf(await side.runtime.snapshot(), "# Side heading");
    await side.runtime.setUserMessageMarkdown(sideId, false);
    const sideParts = (await side.runtime.snapshot()).parts;
    expect(sideParts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: sideId, renderAs: undefined })]),
    );
    expect((await side.runtime.history?.(sideId))?.parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: sideId, renderAs: undefined })]),
    );
    const preview = await f.serviceRuntime.runPromise(f.service.inspectSideChat(fork.sessionId));
    expect(preview?.parts).toEqual(sideParts);
    await expect(side.runtime.setUserMessageMarkdown(secondId, true)).rejects.toThrow(
      "not in the active conversation",
    );
    await expect(reopened.runtime.setUserMessageMarkdown(sideId, true)).rejects.toThrow(
      "not in the active conversation",
    );
    expect((await reopened.runtime.snapshot()).parts).toEqual(formatted);
    // Display writes do not change the exact inherited model prefix or side-chat input.
    const sideRequest = f.requests.at(-1)!;
    expect(JSON.stringify(sideRequest)).toContain("# Authored heading");
    expect(JSON.stringify(sideRequest)).toContain("# Plain heading");
    expect(JSON.stringify(sideRequest)).toContain("# Side heading");
    await side.close();
    await reopened.close();

    const again = await f.open(undefined, undefined, scope);
    const sideAgain = await f.openSideChat(fork.sessionId);
    expect((await again.runtime.snapshot()).parts).toEqual(formatted);
    expect((await sideAgain.runtime.snapshot()).parts).toEqual(sideParts);
    await sideAgain.runtime.setUserMessageMarkdown(sideId, true);
    await again.runtime.setUserMessageMarkdown(firstId, true);
    await again.runtime.setUserMessageMarkdown(secondId, false);
    await sideAgain.close();
    await again.close();
    const final = await f.open(undefined, undefined, scope);
    const finalSide = await f.openSideChat(fork.sessionId);
    expect((await final.runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryId: firstId, renderAs: "markdown" }),
        expect.objectContaining({ entryId: secondId, renderAs: undefined }),
      ]),
    );
    expect((await finalSide.runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: sideId, renderAs: "markdown" })]),
    );
  },
);

it.each(
  [CAKE_CHAT_SESSION_ID, projectChatSessionId("/interview-project")].flatMap((sessionId) =>
    [false, true].map((cancel) => ({ sessionId, cancel })),
  ),
)(
  "routes native side-chat interviews through the real configured factory without parent authority ($sessionId, cancel=$cancel)",
  async ({ sessionId, cancel }) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "interview-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("Parent question", "prompt", [], false, ids.first);
    const before = (await chat.runtime.snapshot()).parts;
    const fork = await chat.runtime.fork(
      entryOf(await chat.runtime.snapshot(), "Parent question"),
      "Side chat",
    );
    const entered =
      Promise.withResolvers<
        Parameters<NonNullable<CakeSessionRuntimeSetup["requestInterview"]>>[0]
      >();
    const response = Promise.withResolvers<undefined | { choice: string }>();
    const side = await f.openSideChat(fork.sessionId, async (record) => {
      entered.resolve(record);
      return response.promise;
    });
    f.answer((index) =>
      index === 2
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "native-interview",
              name: "cake",
              arguments: {
                command: "interview.open",
                input: {
                  request: {
                    protocol: "cake.request/v1",
                    id: "native-question",
                    title: "Choose a direction",
                    responseSchema: { type: "object", properties: { choice: { type: "string" } } },
                    view: {
                      type: "form",
                      fields: [{ id: "choice", label: "Choice", type: "text" }],
                    },
                    fallback: { markdown: "Choose a direction." },
                  },
                },
              },
            },
          ])
        : durableAnswer("Side answer"),
    );
    const pending = side.runtime.prompt("Interview me here", "prompt", [], false, ids.second);
    const record = await Promise.race([
      entered.promise,
      pending.then(async () => {
        throw new Error(JSON.stringify((await side.runtime.snapshot()).parts));
      }),
    ]);
    expect(record.sessionId).toBe(fork.sessionId);
    const waiting = (await side.runtime.snapshot()).parts.find((part) => part.kind === "tool");
    expect(waiting).toMatchObject({ state: "running", interview: record });
    expect((await chat.runtime.snapshot()).parts).toEqual(before);
    response.resolve(cancel ? undefined : { choice: "Left" });
    await pending;
    const settled = (await side.runtime.snapshot()).parts;
    expect(settled.find((part) => part.kind === "tool")).toMatchObject({
      interview: record,
      interviewResult: cancel
        ? { interviewId: record.id, cancelled: true }
        : { interviewId: record.id, cancelled: false, value: { choice: "Left" } },
    });
    await side.close();
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    const restored = await f.openSideChat(fork.sessionId);
    expect((await restored.runtime.snapshot()).parts).toEqual(settled);
    expect((await reopened.runtime.snapshot()).parts).toEqual(before);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/internal-project")])(
  "projects typed Workboard wakes as application context through permanent chat admission and reopen (%s)",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "internal-wake-chat") };
    const chat = await f.open(undefined, undefined, scope);
    const text =
      "<system-reminder>\nWorkboard delivery (family-board-private): entries #3. Read boards.read.\n</system-reminder>";
    const internal = {
      _tag: "WorkboardDelivery" as const,
      boardId: "family-board-private",
      sequences: [3],
    };
    await chat.runtime.prompt(
      text,
      "follow-up",
      [],
      false,
      "board-wake",
      undefined,
      false,
      undefined,
      internal,
    );
    expect(JSON.stringify(f.requests)).toContain("Workboard delivery (family-board-private)");
    const parts = (await chat.runtime.snapshot()).parts;
    expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toEqual([]);
    expect(parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "context", title: "Workboard" })]),
    );
    expect(JSON.stringify(parts)).not.toContain("family-board-private");
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    expect((await reopened.runtime.snapshot()).parts).toEqual(parts);
    await reopened.runtime.prompt(text, "prompt", [], false, "quoted-by-user");
    expect(
      (await reopened.runtime.snapshot()).parts.filter(
        (part) => part.kind === "text" && part.role === "user",
      ),
    ).toEqual([expect.objectContaining({ text })]);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")])(
  "captures and preserves the exact durable source-result entry for %s",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "source-result") };
    const text = "[Drawing](cake://artifact/result)";
    f.answer(() => durableAnswer(text));
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt(
      encodeCrossSessionMessage("Produce the drawing", {
        version: 1,
        messageId: ids.first,
        threadId: ids.first,
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "reply",
        sender: { kind: "cake-chat", sessionId: "creator", title: "Creator" },
      }),
      "prompt",
      [],
      false,
      ids.first,
    );
    const entryId = entryOf(await chat.runtime.snapshot(), text);
    expect(f.results).toEqual([
      expect.objectContaining({ text, entryId, respondsToSessionId: "creator" }),
    ]);
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    expect(entryOf(await reopened.runtime.snapshot(), text)).toBe(entryId);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/overflow-project")])(
  "recovers unexpected overflow and delivers one exact correlated result for permanent chat %s",
  async (sessionId) => {
    const f = await fixture();
    f.warmCache();
    f.answer((index) =>
      index === 2
        ? {
            ...durableAnswer(""),
            stopReason: "error",
            errorMessage: "prompt is too long: 200001 tokens > 200000 maximum",
          }
        : durableAnswer("Recovered result"),
    );
    const scope = { sessionId, sessionDir: join(f.directory, "overflow-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt(
      "INTEGRATION_OVERFLOW_ORIGINAL ".repeat(100),
      "prompt",
      [],
      false,
      ids.first,
    );
    await chat.runtime.prompt(
      encodeCrossSessionMessage("CURRENT_CORRELATED_INPUT", {
        version: 1,
        messageId: ids.second,
        threadId: ids.second,
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "reply",
        sender: { kind: "cake-chat", sessionId: "creator", title: "Creator" },
      }),
      "prompt",
      [],
      false,
      ids.second,
    );
    expect(f.requests).toHaveLength(3);
    expect(JSON.stringify(f.requests[2])).toContain("CURRENT_CORRELATED_INPUT");
    expect(JSON.stringify(f.requests[2])).not.toContain(
      "INTEGRATION_OVERFLOW_ORIGINAL ".repeat(100),
    );
    const results = f.results.filter((result) => result.respondsToSessionId === "creator");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ text: "Recovered result", entryId: expect.any(String) });
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    const originals = JSON.stringify((await reopened.runtime.snapshot()).parts);
    expect(originals).toContain("INTEGRATION_OVERFLOW_ORIGINAL");
    expect(originals).toContain("CURRENT_CORRELATED_INPUT");
    expect(originals).toContain(results[0]!.entryId!);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/scoped")])(
  "delivers universal and durable guidance exactly once in %s and inherited side chats",
  async (sessionId) => {
    const f = await fixture();
    let global = "UNIVERSAL_SCOPE";
    const scope = { sessionId, sessionDir: f.sessionDir, personalInstructions: async () => global };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("First question", "prompt", [], false, ids.first);
    const first = getSystemMessageText(getCurrentSystemMessage(f.requests.at(-1)!.messages)!);
    expect(first.split("UNIVERSAL_SCOPE")).toHaveLength(2);
    expect(first.split("Coordinate independent Project Sessions")).toHaveLength(2);
    const before = await chat.runtime.snapshot();
    const fork = await chat.runtime.fork(entryOf(before, "First question"), "Side chat");
    global = "UPDATED_UNIVERSAL_SCOPE";
    const side = await f.openSideChat(fork.sessionId);
    await side.runtime.prompt("Follow up", "prompt", [], false, ids.second);
    const next = getSystemMessageText(getCurrentSystemMessage(f.requests.at(-1)!.messages)!);
    expect(next.split("UPDATED_UNIVERSAL_SCOPE")).toHaveLength(2);
    expect(next.split("Coordinate independent Project Sessions")).toHaveLength(2);
    expect(next.replaceAll("UPDATED_UNIVERSAL_SCOPE", "")).not.toContain("UNIVERSAL_SCOPE");
    await side.close();
    await chat.close();
  },
);

it("caps diagnostic bodies across eight disposed permanent chat runtimes without losing metadata", async () => {
  const body = (requestNumber: number) => ({
    marker: `request-${requestNumber}`,
    data: "x".repeat(3 * 1024 * 1024),
  });
  const f = await fixture(body);
  const scopes = Array.from({ length: 8 }, (_, index) => ({
    sessionId: projectChatSessionId(`/inspection-${index}`),
    sessionDir: join(f.directory, `inspection-${index}`),
  }));
  for (const scope of scopes) {
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("Capture diagnostics", "prompt", [], false, ids.first);
    await chat.close();
  }
  let retainedBytes = 0;
  const entryIds = [];
  for (const [index, { sessionId }] of scopes.entries()) {
    const history = await f.serviceRuntime.runPromise(f.service.requestHistory(sessionId));
    expect(history.maxBytes).toBe(16 * 1024 * 1024);
    expect(history.entries).toHaveLength(1);
    const entry = history.entries[0]!;
    entryIds.push(entry.id);
    expect(entry).toMatchObject({ sessionId, state: "completed", boundary: "provider-payload" });
    const payload = await f.serviceRuntime.runPromise(
      f.service.requestPayload(entry.id, sessionId),
    );
    if (index < 3) {
      expect(payload.raw).toBeUndefined();
      expect(payload.entry.limitation).toContain("Exact body export is unavailable");
    } else {
      expect(payload.raw).toBe(JSON.stringify(body(index + 1)));
      retainedBytes += Buffer.byteLength(payload.raw!);
    }
  }
  expect(retainedBytes).toBeGreaterThan(15 * 1024 * 1024);
  expect(retainedBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
  const cleared = scopes.at(-1)!.sessionId;
  await f.serviceRuntime.runPromise(f.service.clearRequestHistory(cleared));
  expect((await f.serviceRuntime.runPromise(f.service.requestHistory(cleared))).entries).toEqual(
    [],
  );
  await expect(
    f.serviceRuntime.runPromise(f.service.requestPayload(entryIds.at(-1)!, cleared)),
  ).rejects.toThrow("cleared or evicted");
  const neighbor = scopes.at(-2)!.sessionId;
  const other = await f.serviceRuntime.runPromise(
    f.service.requestPayload(entryIds.at(-2)!, neighbor),
  );
  expect(other.raw).toBe(JSON.stringify(body(7)));
});

it("isolates global and project originals, requests and side-chat Harnesses across reopen", async () => {
  const f = await fixture();
  const scopes = [
    { sessionId: CAKE_CHAT_SESSION_ID, sessionDir: f.sessionDir },
    {
      sessionId: projectChatSessionId("/zombies"),
      sessionDir: join(f.directory, "project-chats", "zombies"),
    },
    {
      sessionId: projectChatSessionId("/finances"),
      sessionDir: join(f.directory, "project-chats", "finances"),
    },
  ];
  const originals = ["GLOBAL_PRIVATE", "ZOMBIES_PRIVATE", "FINANCES_PRIVATE"];
  const opened = [];
  const forks = [];
  for (const [index, scope] of scopes.entries()) {
    const chat = await f.open(undefined, undefined, scope);
    opened.push(chat);
    await chat.runtime.prompt(originals[index]!, "prompt", [], false, ids.first);
    const before = await chat.runtime.snapshot();
    const fork = await chat.runtime.fork(entryOf(before, originals[index]!), "Side chat");
    expect(fork.sessionId.startsWith(scope.sessionId + ":side-chat:")).toBe(true);
    forks.push(fork);
  }
  expect(new Set(forks.map((fork) => fork.sessionId)).size).toBe(3);
  for (const [index, scope] of scopes.entries()) {
    const chat = opened[index]!;
    const preview = await f.serviceRuntime.runPromise(
      f.service.inspectSideChat(forks[index]!.sessionId),
    );
    expect(preview?.sessionId).toBe(forks[index]!.sessionId);
    expect(sideTextParts(preview?.parts ?? [])).toEqual({
      inherited: [
        { role: "user", text: originals[index] },
        { role: "assistant", text: "Done" },
      ],
      own: [],
    });
    const history = await f.serviceRuntime.runPromise(f.service.requestHistory(scope.sessionId));
    expect(history.entries).toHaveLength(1);
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    await reopened.runtime.prompt("Recall our earlier discussion", "prompt", [], false, ids.second);
    const request = JSON.stringify(f.requests.at(-1));
    expect(request).toContain(originals[index]);
    for (const other of originals.filter((_, i) => i !== index))
      expect(request).not.toContain(other);
    const summary = await f.serviceRuntime.runPromise(
      f.service.catalogEntry(scope.sessionDir, scope.sessionId),
    );
    expect(summary?.id).toBe(scope.sessionId);
    expect(summary?.messageCount).toBe(4);
    const side = await f.openSideChat(forks[index]!.sessionId);
    await side.runtime.prompt("Continue only this side discussion", "prompt", [], false, ids.third);
    const sideRequest = JSON.stringify(f.requests.at(-1));
    expect(sideRequest).toContain(originals[index]);
    for (const other of originals.filter((_, i) => i !== index))
      expect(sideRequest).not.toContain(other);
    await side.close();
    await reopened.close();
  }
});

it("saves and reloads global Pi settings while permanent Cake Chat is busy without losing its turn, queue or history", async () => {
  const f = await fixture();
  const { runtime } = await f.open();
  const settingsRuntime = ManagedRuntime.make(
    Layer.mergeAll(
      makePiSettingsLive(f.agentDir).pipe(
        Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
      ),
      fakeCakeSessionRuntimes({
        reloadAll: () =>
          Effect.tryPromise({
            try: () => runtime.reload!(),
            catch: (cause) =>
              new SessionRuntimeError({ operation: "reloadAll", message: String(cause) }),
          }),
      }),
    ),
  );
  cleanup.push(() => settingsRuntime.dispose());
  f.hold(true);
  const pending = runtime.prompt("Retain this active turn", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const queued = runtime.prompt("Retain this queued input", "follow-up", [], false, ids.second);
  // Provider readiness precedes publication of the streaming assistant part.
  // Compare reload snapshots only after both the held response and queue are visible.
  const before = await f.waitSnapshot(
    runtime,
    (snapshot) =>
      snapshot.parts.some(
        (part) => part.kind === "text" && part.role === "assistant" && part.status === "streaming",
      ) &&
      snapshot.parts.some(
        (part) =>
          part.kind === "text" &&
          part.text === "Retain this queued input" &&
          part.deliveryState === "queued",
      ),
  );
  const updated = await settingsRuntime.runPromise(
    piSettingsHandlers["piSettings.update"]({
      update: { key: "defaultTools", value: ["+codemode"] },
    }),
  );
  expect(updated.defaultTools).toEqual(["+codemode"]);
  await settingsRuntime.runPromise(
    piSettingsHandlers["piSettings.update"]({
      update: { key: "autoCompact", value: false },
    }),
  );
  await settingsRuntime.runPromise(piSettingsHandlers["piSettings.reload"]());
  const after = await runtime.snapshot();
  expect(after.piSettings?.autoCompact).toBe(false);
  expect(after.streaming).toBe(true);
  expect(after.sessionFile).toBe(before.sessionFile);
  expect(after.model).toEqual(before.model);
  expect(after.parts).toEqual(before.parts);
  expect(f.requests).toHaveLength(1);
  f.hold(false);
  f.finishes[0]!();
  await pending;
  await queued;
  const settled = await f.waitSnapshot(
    runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.some(
        (part) =>
          part.kind === "text" && part.text === "Retain this queued input" && !part.deliveryState,
      ),
  );
  expect(JSON.stringify(settled.parts)).toContain("Retain this active turn");
  expect(f.requests).toHaveLength(2);
});

it.each(
  [CAKE_CHAT_SESSION_ID, projectChatSessionId("/report-evidence-project")].flatMap((sessionId) =>
    ["plain", "passive-notice", "agent-update"].map((queuedKind) => ({ sessionId, queuedKind })),
  ),
)(
  "attests current-input commentary through the SQLite control path with $queuedKind queued ($sessionId)",
  async ({ sessionId, queuedKind }) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "report-evidence-chat") };
    const notice =
      "Both investigations confirmed current defects. [Full agent response](cake://session/worker?message=result)";
    const input = {
      ids: [ids.first, ids.second],
      disposition: "communicated" as const,
      communicatedText: notice,
    };
    const receipts: unknown[] = [];
    const controlFailures: string[] = [];
    let capturedBoundary = false;
    let openedRuntime: CakeSessionRuntime | undefined;
    const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
      tools: backendAgentTools().filter((tool) => tool.command === "sessions.reports.acknowledge"),
      invoke: async (invocation) => {
        const result = await handles
          .runPromise(
            Effect.gen(function* () {
              const request = yield* Schema.decodeUnknownEffect(PendingReportAcknowledge)(
                invocation.arguments,
              );
              const handle = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
              const snapshot = yield* handle.snapshot();
              const consumedOriginal = snapshot.parts.findLast(
                (part) =>
                  part.kind === "text" &&
                  part.role === "user" &&
                  part.entryId !== undefined &&
                  !part.deliveryState,
              );
              const originals = yield* Schema.decodeUnknownEffect(MessageListResult)(
                yield* handle.inspectSession({
                  kind: "messages-list",
                  roles: ["user"],
                  limit: 100,
                }),
              );
              expect(originals.total).toBe(1);
              expect(consumedOriginal).toMatchObject({
                text: "Report both investigations",
                entryId: originals.messages[0]?.entryId,
              });
              if (queuedKind !== "plain") {
                const legacyBoundary = snapshot.parts.findLast(
                  (part) => part.kind === "text" && part.role === "user" && !part.deliveryState,
                );
                const replyIndex = snapshot.parts.findIndex(
                  (part) =>
                    part.kind === "text" && part.role === "assistant" && part.text === notice,
                );
                if (!legacyBoundary || legacyBoundary.kind !== "text" || !consumedOriginal)
                  throw new Error("Expected both projected and consumed boundaries");
                expect(legacyBoundary).toMatchObject({
                  id:
                    queuedKind === "passive-notice"
                      ? "passive-queued-fyi"
                      : "agent-update-queued-fyi",
                });
                expect(legacyBoundary.entryId).toBeUndefined();
                expect(snapshot.parts.indexOf(legacyBoundary)).toBeGreaterThan(replyIndex);
                expect(snapshot.parts.indexOf(consumedOriginal)).toBeLessThan(replyIndex);
                if (!capturedBoundary) {
                  capturedBoundary = true;
                  console.info("Receipt input-boundary evidence", {
                    sessionId,
                    queuedKind,
                    consumedOriginalEntryId: originals.messages[0]?.entryId,
                    unconsumedUiBoundaryId: legacyBoundary.id,
                    unconsumedUiEntryId: legacyBoundary.entryId,
                  });
                }
                expect(snapshot.parts).toEqual(
                  expect.arrayContaining([
                    expect.objectContaining({
                      kind: "text",
                      text: "Queued next question",
                      deliveryState: "queued",
                    }),
                  ]),
                );
              }
              expect(snapshot.streaming).toBe(true);
              expect(snapshot.parts).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({
                    kind: "text",
                    role: "assistant",
                    text: notice,
                    status: "complete",
                    entryId: expect.any(String),
                  }),
                ]),
              );
              return yield* pendingReports.acknowledge(sessionId, request);
            }).pipe(Effect.scoped),
          )
          .catch((error: unknown) => {
            controlFailures.push(String(error));
            throw error;
          });
        receipts.push(result);
        return toJsonValue(result);
      },
    };
    const handles = ManagedRuntime.make(
      Layer.mergeAll(
        makeCakeSessionRuntimesLayer({
          sessionIds: () => Stream.empty,
          catalog: () => Stream.empty,
          catalogEntry: () => Effect.succeed(undefined),
          inspect: () => Effect.succeed(undefined),
          changelog: () => Effect.succeed(""),
          createRuntime: (options) =>
            Effect.tryPromise({
              try: async () => {
                openedRuntime = (await f.open(control, undefined, scope, options.onEvent)).runtime;
                return openedRuntime;
              },
              catch: (cause) =>
                new SessionRuntimeError({ operation: "fixture", message: String(cause) }),
            }),
        }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
        familyStorageHarness().layer,
      ),
    );
    cleanup.push(() => handles.dispose());
    const handle = await handles.runPromise(
      Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        for (const id of input.ids)
          yield* storage.deferReferenceNotice({
            id,
            recipientSessionId: sessionId,
            text: "Worker report",
          });
        return yield* (yield* CakeSessionRuntimes).acquire({
          ...runtimeOptions({ ...scope, cwd: f.directory, globalControl: control }),
          profile: { _tag: "CakeChatSession" },
        });
      }).pipe(Effect.scoped),
    );
    const attest = (request = input, caller = sessionId) =>
      handles.runPromise(
        Effect.result(pendingReports.acknowledge(caller, request)).pipe(Effect.scoped),
      );
    expect((await attest())._tag).toBe("Failure"); // Planned prose has not been emitted.
    expect((await attest(input, "wrong-caller"))._tag).toBe("Failure");
    expect((await attest({ ...input, ids: ["unknown-report"] }))._tag).toBe("Failure");
    const runtime = openedRuntime;
    if (!runtime) throw new Error("Expected the opened permanent runtime");
    f.hold(queuedKind !== "plain");
    f.answer((index) =>
      index === 1
        ? durableAnswer("", [
            { type: "text", text: notice, textSignature: "fixture-commentary-signature" },
            {
              type: "toolCall",
              id: "ack-report",
              name: "cake",
              arguments: { command: "sessions.reports.acknowledge", input },
            },
            {
              type: "toolCall",
              id: "ack-report-retry",
              name: "cake",
              arguments: { command: "sessions.reports.acknowledge", input },
            },
          ])
        : durableAnswer("Done"),
    );
    await handles.runPromise(handle.prompt("Report both investigations"));
    let queued: Promise<void> | undefined;
    if (queuedKind !== "plain") {
      await f.waitSnapshot(runtime, (snapshot) =>
        snapshot.parts.some(
          (part) =>
            part.kind === "text" &&
            part.role === "assistant" &&
            part.text === notice &&
            part.status === "streaming",
        ),
      );
      const notices =
        queuedKind === "passive-notice"
          ? [
              {
                id: "queued-fyi",
                text: "Unconsumed worker FYI",
                crossSession: {
                  version: 1 as const,
                  messageId: ids.first,
                  threadId: ids.second,
                  sequence: 1,
                  expectsResponse: false,
                  sender: {
                    sessionId: "worker",
                    title: "Worker",
                    kind: "project-session" as const,
                  },
                },
              },
            ]
          : [];
      const text =
        "Queued next question" +
        (notices.length ? `\n\n${passiveNoticeContext(notices)}` : "\n\nUnconsumed worker FYI");
      const internal: InternalInput = {
        _tag: "UserWithReminders",
        userText: "Queued next question",
        text,
        notices,
        updates:
          queuedKind === "agent-update"
            ? [
                {
                  id: "queued-fyi",
                  text: "Unconsumed worker FYI",
                  source: { title: "Worker", href: "cake://session/worker" },
                },
              ]
            : [],
      };
      queued = runtime.prompt(
        text,
        "follow-up",
        [],
        false,
        "00000000-0000-4000-8000-000000000005",
        undefined,
        undefined,
        undefined,
        internal,
      );
      await f.waitSnapshot(
        runtime,
        (snapshot) =>
          snapshot.parts.some(
            (part) =>
              part.id ===
              (queuedKind === "passive-notice" ? "passive-queued-fyi" : "agent-update-queued-fyi"),
          ) &&
          snapshot.parts.some((part) => part.kind === "text" && part.deliveryState === "queued"),
      );
      f.hold(false);
      const finish = f.finishes[0];
      if (!finish) throw new Error("Expected the held provider response");
      finish();
    }
    await f.waitSnapshot(
      runtime,
      (snapshot) =>
        !snapshot.streaming &&
        snapshot.parts.some(
          (part) => part.kind === "text" && part.role === "assistant" && part.text === "Done",
        ),
    );
    await queued;
    if (queuedKind !== "plain") {
      expect(
        await handles.runPromise(handle.hasAdmittedInput!("00000000-0000-4000-8000-000000000005")),
      ).toBe(true);
      expect(await handles.runPromise(handle.hasAdmittedInput!(crypto.randomUUID()))).toBe(false);
    }
    expect(controlFailures).toEqual([]);
    expect(receipts).toHaveLength(2);
    expect(receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          assistantPartId: expect.any(String),
          disposition: "communicated",
        }),
        expect.objectContaining({ alreadyHandled: true }),
      ]),
    );
    expect(await handles.runPromise(pendingReports.list(sessionId, {}))).toMatchObject({
      total: 0,
    });

    await handles.runPromise(
      Effect.gen(function* () {
        yield* (yield* SessionFamilyStorage).deferReferenceNotice({
          id: ids.third,
          recipientSessionId: sessionId,
          text: "Another worker report",
        });
      }),
    );
    const nextInput = { ...input, ids: [ids.third] };
    if (queuedKind !== "plain") expect((await attest(nextInput))._tag).toBe("Failure"); // Once the queued input is consumed, its boundary is real.
    await runtime.prompt("Unrelated next question", "prompt", [], false, ids.second);
    expect((await attest(nextInput))._tag).toBe("Failure"); // No old reply across a consumed input.
    expect((await attest())._tag).toBe("Success"); // A duplicate handled request remains idempotent.

    f.answer(() => durableAnswer(notice));
    f.hold(true);
    const interrupted = runtime
      .prompt("Interrupted report", "prompt", [], false, ids.third)
      .catch((error: unknown) => error);
    await f.waitSnapshot(runtime, (snapshot) =>
      snapshot.parts.some(
        (part) =>
          part.kind === "text" &&
          part.role === "assistant" &&
          part.text === notice &&
          part.status === "streaming",
      ),
    );
    expect((await attest(nextInput))._tag).toBe("Failure"); // Partial live text is not a durable original.
    await runtime.abort();
    await interrupted;
    expect((await attest(nextInput))._tag).toBe("Failure"); // Freezing the display must not mint an entry identity.
    expect((await runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "text",
          role: "assistant",
          text: notice,
          status: "complete",
          entryId: undefined,
        }),
      ]),
    );

    f.hold(false);
    f.answer(() => ({
      ...durableAnswer(notice),
      stopReason: "error",
      errorMessage: "Fixture response failed",
    }));
    await runtime
      .prompt("Errored report", "prompt", [], false, "00000000-0000-4000-8000-000000000004")
      .catch((_error: unknown) => undefined);
    expect((await runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "text",
          role: "assistant",
          text: notice,
          status: "error",
          entryId: expect.any(String),
        }),
      ]),
    );
    expect((await attest(nextInput))._tag).toBe("Failure");
    expect(await handles.runPromise(pendingReports.list(sessionId, {}))).toMatchObject({
      total: 1,
    });
  },
);

it("self-switches through the real Durable Cake tool after recording its accepted receipt", async () => {
  const f = await fixture();
  const configuration = {
    provider: "openai",
    modelId: "switched",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  f.answer((index) =>
    index === 1
      ? {
          ...durableAnswer("Switching"),
          stopReason: "toolUse",
          content: [
            {
              type: "toolCall",
              id: "self-switch",
              name: "cake",
              arguments: {
                command: "sessions.set-model",
                input: { sessionId: CAKE_CHAT_SESSION_ID, model: configuration },
              },
            },
          ],
        }
      : durableAnswer("Continued"),
  );
  const receipts: unknown[] = [];
  const switchCompleted = Deferred.makeUnsafe<void>();
  let openedRuntime: CakeSessionRuntime | undefined;
  const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
    tools: backendAgentTools().filter((tool) => tool.command === "sessions.set-model"),
    invoke: async (invocation) => {
      expect(invocation.toolCallId).toBe("self-switch");
      const result = await handles.runPromise(
        Effect.gen(function* () {
          const handle = yield* (yield* CakeSessionRuntimes).acquireSession(CAKE_CHAT_SESSION_ID);
          return yield* handle.switchModel(configuration, invocation.toolCallId);
        }).pipe(Effect.scoped),
      );
      receipts.push(result);
      return {
        ok: true,
        command: "sessions.set-model",
        sessionId: CAKE_CHAT_SESSION_ID,
        receipt: result,
      };
    },
  };
  const handles = ManagedRuntime.make(
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.tryPromise({
          try: async () => {
            openedRuntime = (await f.open(control, undefined, undefined, options.onEvent)).runtime;
            return openedRuntime;
          },
          catch: (cause) =>
            new SessionRuntimeError({ operation: "fixture", message: String(cause) }),
        }),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  cleanup.push(() => handles.dispose());
  const handle = await handles.runPromise(
    Effect.gen(function* () {
      return yield* (yield* CakeSessionRuntimes).acquire({
        ...runtimeOptions({ sessionId: CAKE_CHAT_SESSION_ID, globalControl: control }),
        profile: { _tag: "CakeChatSession" },
        onSessionChanged: Deferred.succeed(switchCompleted, undefined),
      });
    }).pipe(Effect.scoped),
  );
  await handles.runPromise(handle.prompt("Change your model and continue"));
  const runtime = openedRuntime;
  if (!runtime) throw new Error("Expected the opened permanent runtime");
  const final = await f.waitSnapshot(
    runtime,
    (value) =>
      !value.streaming &&
      value.model?.id === "switched" &&
      value.parts.some(
        (part) => part.kind === "text" && part.text === "Continue." && !part.deliveryState,
      ),
  );
  await Effect.runPromise(Deferred.await(switchCompleted));
  expect(receipts).toEqual([expect.objectContaining({ status: "accepted", stage: "receipt" })]);
  expect(await handles.runPromise(handle.modelSwitchStatus())).toMatchObject({
    status: "continued",
    stage: "complete",
  });
  expect(
    final.parts.filter(
      (part) => part.kind === "text" && part.role === "user" && part.text === "Continue.",
    ),
  ).toHaveLength(1);
  expect(f.selectedModels).toContain("switched");
});

it("switches a running permanent chat only after Durable cleanup, retaining queued human input and persisted model", async () => {
  const f = await fixture();
  const { runtime, close } = await f.open();
  f.hold(true);
  const first = runtime
    .prompt("Original work", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const queued = runtime.prompt("Queued human input", "follow-up", [], false, ids.second);
  await f.waitSnapshot(runtime, (value) =>
    value.parts.some(
      (part) =>
        part.kind === "text" &&
        part.text === "Queued human input" &&
        part.deliveryState === "queued",
    ),
  );
  const handles = ManagedRuntime.make(
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: () => Effect.succeed(runtime),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  cleanup.push(() => handles.dispose());
  f.hold(false);
  const result = await handles.runPromise(
    Effect.gen(function* () {
      const handle = yield* (yield* CakeSessionRuntimes).acquire({
        ...runtimeOptions({
          sessionId: CAKE_CHAT_SESSION_ID,
          globalControl: { tools: [], invoke: async () => ({}) },
        }),
        profile: { _tag: "CakeChatSession" },
      });
      return yield* handle.switchModel({
        provider: "openai",
        modelId: "switched",
        thinkingLevel: "off",
        fastMode: false,
      });
    }).pipe(Effect.scoped),
  );
  expect(result.status).toBe("continued");
  expect(await first).toBeInstanceOf(Error);
  await queued;
  const final = await f.waitSnapshot(
    runtime,
    (value) =>
      !value.streaming &&
      value.parts.some(
        (part) => part.kind === "text" && part.text === "Continue." && !part.deliveryState,
      ),
  );
  expect(final.model?.id).toBe("switched");
  expect(f.selectedModels[0]).toBe("fixture");
  expect(f.selectedModels.slice(1).every((id) => id === "switched")).toBe(true);
  for (const text of ["Original work", "Queued human input", "Continue."])
    expect(
      final.parts.filter(
        (part) =>
          part.kind === "text" && part.role === "user" && part.text === text && !part.deliveryState,
      ),
    ).toHaveLength(1);
  await close();
  const reopened = await f.open();
  expect((await reopened.runtime.snapshot()).model?.id).toBe("switched");
});

it("keeps attachment bytes out of provider input, originals, zoom and future memory across compaction and reopen", async () => {
  const f = await fixture();
  const vault = ManagedRuntime.make(makeTaskInputStorageLive(f.directory));
  cleanup.push(() => vault.dispose());
  const secret = "PRIVATE_LOG_SENTINEL " + "exact log text\r\n".repeat(500);
  const data = Buffer.from("PRIVATE_IMAGE_SENTINEL").toString("base64");
  const attachments = [
    { kind: "text" as const, name: "Pasted text", text: secret },
    { kind: "image" as const, name: "screenshot.png", mimeType: "image/png", data },
  ];
  const refs = await vault.runPromise(prepareTaskInputs(CAKE_CHAT_SESSION_ID, true, attachments));
  const first = await f.open();
  await expect(first.runtime.prompt("Research", "prompt", attachments)).rejects.toThrow(
    "references only",
  );
  expect(f.requests).toHaveLength(0);
  await first.runtime.prompt(
    `Research these inputs. ${"Coordinator instruction. ".repeat(300)}`,
    "prompt",
    [...refs],
    false,
    ids.first,
  );
  await first.runtime.compact("Retain task references");
  await first.close();
  const before = f.requests.length;
  f.answer((index) =>
    index === before + 1
      ? durableAnswer("", [
          { type: "toolCall", id: "zoom-input", name: "zoom", arguments: { id: 1, n: 1 } },
        ])
      : durableAnswer("Done"),
  );
  const reopened = await f.open();
  await reopened.runtime.prompt("Continue coordination", "prompt", [], false, ids.second);
  expect(f.summarize).toHaveBeenCalled();
  // zoom reads the exact original, not merely the currently compacted provider view.
  const history = await reopened.runtime.snapshot();
  expect(f.requests.length).toBeGreaterThanOrEqual(before + 2);
  expect(JSON.stringify(f.requests)).toContain("zoom-input");
  const combined = JSON.stringify([f.requests, f.summarize.mock.calls, history]);
  for (const payload of ["PRIVATE_LOG_SENTINEL", "PRIVATE_IMAGE_SENTINEL", secret, data])
    expect(combined).not.toContain(payload);
  expect(JSON.stringify(history.parts)).toContain("Pasted text");
  const storage = await vault.runPromise(TaskInputStorage);
  const selected = refs.flatMap((ref) => (ref.kind === "input" ? [ref.id] : []));
  const grants = await vault.runPromise(
    storage.authorizeForward(CAKE_CHAT_SESSION_ID, selected, ids.third),
  );
  const delivered = await vault.runPromise(
    prepareTaskInputs(
      ids.third,
      false,
      grants.map((reference) => ({ kind: "forwarded-input", name: "Attachment", reference })),
    ),
  );
  const [file, image] = delivered;
  if (file?.kind !== "file") throw new Error("Expected log file");
  expect(await readFile(file.path, "utf8")).toBe(secret);
  expect(image).toMatchObject({
    kind: "image",
    name: "screenshot.png",
    mimeType: "image/png",
    data,
  });
  if (image?.kind !== "image" || !image.originalPath)
    throw new Error("Expected original image file");
  expect((await readFile(image.originalPath)).toString("base64")).toBe(data);
});

it("explicitly inspects a historical screenshot as provider image pixels after compaction and reopen", async () => {
  const f = await fixture();
  const vault = ManagedRuntime.make(makeTaskInputStorageLive(f.directory));
  cleanup.push(() => vault.dispose());
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=";
  const refs = await vault.runPromise(
    prepareTaskInputs(CAKE_CHAT_SESSION_ID, true, [
      { kind: "image", name: "historical.png", mimeType: "image/png", data },
    ]),
  );
  const ref = refs[0];
  if (ref?.kind !== "input") throw new Error("Missing reference");
  const control = makeAttachmentReferenceControl(CAKE_CHAT_SESSION_ID, (effect, options) =>
    vault.runPromise(effect, options),
  );
  const first = await f.open(undefined, control);
  await first.runtime.prompt(`Keep the reference. ${"context ".repeat(700)}`, "prompt", [...refs]);
  await first.runtime.compact("Keep attachment IDs");
  expect(JSON.stringify(f.requests)).not.toContain(data);
  const messages = Schema.decodeUnknownSync(MessageListResult)(
    await first.runtime.inspectSession({ kind: "messages-list", roles: ["user"], limit: 10 }),
  );
  const original = messages.messages.find((message) =>
    message.inputRefs.some((input) => input.id === ref.id),
  );
  if (!original) throw new Error("Missing exact original message reference");
  expect(JSON.stringify(messages)).not.toContain("Keep the reference");
  expect(JSON.stringify(messages)).not.toContain(data);
  await first.close();
  const before = f.requests.length;
  f.answer((index) =>
    index === before + 1
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "read-exact-image",
            name: "cake",
            arguments: { command: "attachments.read", input: { reference: ref.id } },
          },
        ])
      : durableAnswer("Inspected the screenshot"),
  );
  const reopened = await f.open(undefined, control);
  const exact = Schema.decodeUnknownSync(MessageReadResult)(
    await reopened.runtime.inspectSession({
      kind: "messages-read",
      entryId: original.entryId,
      maxChars: 25,
    }),
  );
  expect(exact.message.ref).toBe(original.ref);
  expect(exact.text).toBe("Keep the reference. context ".slice(0, 25));
  const described = Schema.decodeUnknownSync(MessageListResult)(
    await reopened.runtime.inspectSession({
      kind: "messages-list",
      entryId: original.entryId,
      limit: 1,
    }),
  );
  expect(described.messages).toEqual([original]);
  await expect(
    reopened.runtime.inspectSession({ kind: "messages-read", entryId: "999999999" }),
  ).rejects.toThrow("does not exist");
  await reopened.runtime.prompt("Inspect that earlier screenshot", "prompt", []);
  const toolResults = f.requests
    .slice(before)
    .flatMap((request) => request.messages.filter((message) => message.role === "toolResult"));
  expect(toolResults).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        content: expect.arrayContaining([{ type: "image", mimeType: "image/png", data }]),
      }),
    ]),
  );
  const snapshot = await reopened.runtime.snapshot();
  const inspected = snapshot.parts.find(
    (part) => part.kind === "tool" && part.command === "attachments.read",
  );
  if (inspected?.kind !== "tool") throw new Error("Missing inspection tool result");
  expect(inspected.output).not.toContain(data);
  expect(inspected.outputContent).toContainEqual({ type: "image", mimeType: "image/png", data });
});

it("runs quick bash checks in its scratch directory with bounded, annotated output", async () => {
  const f = await fixture();
  f.answer((index) =>
    index === 1
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "quick-check",
            name: "bash",
            arguments: { command: "pwd; for i in $(seq 1 2000); do echo line-$i; done" },
          },
        ])
      : durableAnswer("Done"),
  );
  const { runtime } = await f.open();
  await runtime.prompt("Check something quickly", "prompt", [], false, ids.first);
  const result = f.requests[1]?.messages.find((message) => message.role === "toolResult");
  if (result?.role !== "toolResult") throw new Error("Missing bash result");
  const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  // The tail is kept, so the first line (pwd) is dropped while the newest output survives.
  expect(text).toContain("line-2000");
  expect(text).not.toContain("line-1\n");
  expect(text).toContain("Output truncated to its end");
  f.answer((index) =>
    index === 3
      ? durableAnswer("", [
          { type: "toolCall", id: "where", name: "bash", arguments: { command: "pwd" } },
        ])
      : durableAnswer("Done"),
  );
  await runtime.prompt("Where are you?", "prompt", [], false, ids.second);
  const where = f.requests[3]?.messages.findLast((message) => message.role === "toolResult");
  expect(JSON.stringify(where)).toContain(join(f.sessionDir, "scratch"));
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/catalog-project")])(
  "repeatDurableSummaryReadsDoNotReinitializeStorage for %s",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "catalog-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.snapshot();
    const exec = vi.spyOn(DatabaseSync.prototype, "exec");
    const summary = () =>
      f.serviceRuntime.runPromise(f.service.catalogEntry(scope.sessionDir, sessionId));
    const preview = () =>
      f.serviceRuntime.runPromise(f.service.inspect(scope.sessionDir, sessionId));
    const expected = await summary();
    const expectedPreview = await preview();
    const writer = new DatabaseSync(chat.runtime.sessionFile, { timeout: 0 });
    writer.exec("BEGIN IMMEDIATE");
    try {
      // WAL reads through the live connection do not contend for the writer lock.
      for (let i = 0; i < 20; i++) {
        expect(await summary()).toEqual(expected);
        expect(await preview()).toEqual(expectedPreview);
      }
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
    // A live identity alone cannot satisfy a query for a different database.
    expect(
      await f.serviceRuntime.runPromise(
        f.service.catalogEntry(join(f.directory, "not-started"), sessionId),
      ),
    ).toBeUndefined();
    expect(exec.mock.calls.filter(([sql]) => sql === "BEGIN IMMEDIATE")).toHaveLength(1);
    expect(exec.mock.calls.filter(([sql]) => sql === "PRAGMA journal_mode = WAL")).toHaveLength(0);
    expect(
      exec.mock.calls.filter(([sql]) => sql === "PRAGMA wal_checkpoint(TRUNCATE)"),
    ).toHaveLength(0);
    expect(f.requests).toHaveLength(0);

    // Closing the existing runtime still owns storage cleanup. A subsequent cold
    // inspection uses its own short-lived reader, never the disposed Harness.
    await chat.close();
    expect(
      exec.mock.calls.filter(([sql]) => sql === "PRAGMA wal_checkpoint(TRUNCATE)"),
    ).toHaveLength(1);
    exec.mockClear();
    expect(await summary()).toEqual(expected);
    expect(await preview()).toEqual(expectedPreview);
    expect(exec.mock.calls.filter(([sql]) => sql === "PRAGMA journal_mode = WAL")).toHaveLength(2);
    expect(
      exec.mock.calls.filter(([sql]) => sql === "PRAGMA wal_checkpoint(TRUNCATE)"),
    ).toHaveLength(2);
    expect(f.requests).toHaveLength(0);
  },
);

it("publishes repair and ordinary compaction status without rereading a completed 13-call transcript", async () => {
  const f = await fixture();
  const openEngine = durableChatEngine.openDurableChatEngine;
  let legacyEngine: Awaited<ReturnType<typeof openEngine>> | undefined;
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementationOnce(async (options) => {
    if (!options.memory) throw new Error("Expected global summary memory");
    legacyEngine = await openEngine({
      ...options,
      memory: {
        ...options.memory,
        strictSummaryFailures: false,
        healGenerations: [],
      },
    });
    return legacyEngine;
  });
  const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
    tools: [
      {
        command: "sessions.list",
        topic: "sessions",
        summary: "List sessions",
        parameters: { type: "object", properties: {} },
      },
    ],
    invoke: async () => ({ sessions: [] }),
  };
  f.answer((index) =>
    index === 1
      ? durableAnswer(
          "",
          Array.from({ length: 13 }, (_, i) => ({
            type: "toolCall",
            id: `work-${i}`,
            name: "cake",
            arguments: { command: "sessions.list" },
          })),
        )
      : durableAnswer("All 13 calls finished."),
  );
  f.summarize.mockRejectedValue(new MemorySummaryError({ reason: "configuration" }));
  const legacy = await f.open(control);
  await legacy.runtime.prompt("REPAIR_ORIGINAL ".repeat(110), "prompt", []);
  await legacy.runtime.compactMemory?.();
  const original = await legacy.runtime.snapshot();
  expect(original.parts.filter((part) => part.kind === "tool").map((part) => part.state)).toEqual(
    Array(13).fill("success"),
  );
  if (!legacyEngine) throw new Error("Missing legacy engine");
  const root = legacyEngine.root;
  await root.commit(async (tx) => {
    // Orphaned derived nodes need not be reachable from the memory tree to
    // reproduce the storage scan boundary on a fresh runtime.
    for (let i = 0; i < 398; i++)
      await tx.appendEntry(root.id, {
        kind: "cake.chat-memory-node/v1",
        data: { text: "Derived" },
      });
  }, BACKGROUND_CONTEXT);
  await legacy.close();

  const events: CakeSessionRuntimeEvent[] = [];
  const firstPublication = Promise.withResolvers<void>();
  const running = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const summaryTime = original.usage?.cakeChatContext?.lastSummary?.completedAt;
  const summarized = Promise.withResolvers<void>();
  const summary = Promise.withResolvers<string>();
  f.summarize.mockImplementation(() => summary.promise);
  const { runtime } = await f.open(control, undefined, undefined, (event) => {
    events.push(event);
    if (event.type === "snapshot" && event.snapshot.thinkingLevel === "low")
      firstPublication.resolve();
    if (event.type !== "usage-updated") return;
    const status = event.usage.cakeChatContext;
    if (status?.memoryHeal?.running) running.resolve();
    if (status?.memoryHeal?.state === "done") finished.resolve();
    if (
      status?.lastSummary?.reason === "manual" &&
      status.lastSummary.completedAt !== summaryTime &&
      !status.activity
    )
      summarized.resolve();
  });
  await runtime.setThinkingLevel("low");
  await firstPublication.promise;
  const reconnected = await runtime.snapshot();
  expect(reconnected.parts).toEqual(original.parts);
  expect(reconnected.historyCursor).toBe(original.historyCursor);
  const readHistory = vi.spyOn(durableChatHistory, "readDurableOriginalPage");
  events.length = 0;
  if (!runtime.memoryHeal || !runtime.compactMemory) throw new Error("Missing memory operations");
  const preview = await runtime.memoryHeal({ action: "preview" });
  expect(preview.preview?.broken).toBeGreaterThan(0);
  await runtime.memoryHeal({ action: "start", concurrency: 1 });
  await running.promise;
  summary.resolve("Rebuilt context only.");
  await finished.promise;
  await runtime.compactMemory();
  await summarized.promise;
  expect(readHistory).not.toHaveBeenCalled();
  expect(events.every((event) => event.type === "usage-updated")).toBe(true);
  const after = await runtime.snapshot();
  expect(after.parts).toEqual(original.parts);
  expect(after.historyCursor).toBe(original.historyCursor);
  expect(after.usage?.cakeChatContext?.memoryHeal).toMatchObject({
    state: "done",
    failed: 0,
    remaining: 0,
  });
  await runtime.prompt("Read the rebuilt context", "prompt", []);
  expect(JSON.stringify(f.requests.at(-1)?.messages)).toContain("Rebuilt context only.");
});

it("executes the production memory_repair tool for a degraded range written by an older runtime", async () => {
  const f = await fixture();
  const openEngine = durableChatEngine.openDurableChatEngine;
  const legacy = vi
    .spyOn(durableChatEngine, "openDurableChatEngine")
    .mockImplementationOnce((options) => {
      if (!options.memory) throw new Error("Expected global summary memory");
      return openEngine({
        ...options,
        memory: { ...options.memory, strictSummaryFailures: false },
      });
    });
  f.summarize.mockResolvedValue("");
  const first = await f.open();
  await first.runtime.prompt("RECOVER_ORIGINAL ".repeat(100), "prompt", [], true, ids.first);
  await vi.waitFor(async () =>
    expect(
      (await first.runtime.snapshot()).diagnostics.some((diagnostic) =>
        diagnostic.startsWith("Cake Chat memory degraded:"),
      ),
    ).toBe(true),
  );
  await first.close();
  legacy.mockRestore();
  const chat = await f.open();
  f.summarize.mockResolvedValue("Recovered original decision");
  f.answer((index) =>
    index === 2
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "repair",
            name: "memory_repair",
            arguments: { id: 0, n: 1 },
          },
        ])
      : durableAnswer("Recovery finished"),
  );
  await chat.runtime.prompt("Repair the degraded range", "prompt", [], true, ids.second);
  const results = f.requests
    .flatMap((request) => request.messages)
    .filter((message) => message.role === "toolResult" && message.toolName === "memory_repair");
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    role: "toolResult",
    isError: false,
    content: [{ type: "text", text: expect.stringContaining('"repaired":1') }],
  });
  expect(results[0]?.content).toContainEqual({
    type: "text",
    text: expect.stringContaining('"automaticRetry":false'),
  });
  // Three silent attempts degraded the range; the explicit repair made one call.
  expect(f.summarize).toHaveBeenCalledTimes(MEMORY_SUMMARY_ATTEMPTS + 1);
});

it("keeps Global Cake Chat sendable after an idle memory failure with headroom and backfills it later", async () => {
  const f = await fixture();
  let model = "fixture/unavailable";
  const summarize = vi.fn<NonNullable<CakeSessionRuntimeSetup["cakeChatMemory"]>["summarize"]>(
    async ({ onModel }) => {
      onModel?.(model);
      if (model === "fixture/unavailable")
        throw new Error("private credential and provider details");
      return "Recovered the original decision";
    },
  );
  const scope = {
    cakeChatMemory: {
      preferences: () => ({ memoryViewBytes: 4_000, instructions: "" }),
      summarize,
    },
  };
  const first = await f.open(undefined, undefined, scope);
  const original = "IDLE_FAILURE_ORIGINAL ".repeat(100);
  await first.runtime.prompt(original, "prompt", [], false, ids.first);
  const notice = (await f.waitUsage(first.runtime, (usage) => Boolean(usage.cakeChatMemoryNotice)))
    .cakeChatMemoryNotice;
  // The user sees a short excerpt of the provider's message (7eee4ce85). It stays in this
  // notice: never in the transcript, nor in anything sent to a model.
  const excerpt = "private credential and provider details";
  expect(notice).toEqual({ id: 0, n: 1, reason: "completion-failed", model, error: excerpt });
  expect((await first.runtime.snapshot()).usage?.cakeChatMemoryPause).toBeUndefined();
  await first.close();
  const reopened = await f.open(undefined, undefined, scope);
  const snapshot = await reopened.runtime.snapshot();
  expect(snapshot.usage?.cakeChatMemoryNotice).toEqual(notice);
  expect(snapshot.usage?.cakeChatMemoryPause).toBeUndefined();
  expect(
    JSON.stringify({
      ...snapshot,
      usage: { ...snapshot.usage, cakeChatMemoryNotice: undefined },
    }),
  ).not.toContain("private credential");
  await reopened.runtime.assertMemoryReady?.();
  expect(summarize).toHaveBeenCalledTimes(1); // No provider replay on boot/admission.
  // The chat answers with the unsummarized original still in context.
  await reopened.runtime.prompt("Next answer", "prompt", [], false, ids.second);
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests[1]?.messages)).toContain(original);
  model = "fixture/available";
  await reopened.runtime.prompt("Backfill now", "prompt", [], false, ids.third);
  await f.waitUsage(reopened.runtime, (usage) => !usage.cakeChatMemoryNotice);
  expect(summarize.mock.calls.length).toBeGreaterThan(1);
  expect(JSON.stringify([f.requests, summarize.mock.calls])).not.toContain("private credential");
});

it.each([
  "global retry",
  "continue",
  "stop",
  "stop choice",
  "stop active continuation",
  "superseded",
] as const)("reopens a required foreground blocker: %s", async (choice) => {
  const f = await fixture();
  const cutover = choice !== "global retry";
  const openEngine = durableChatEngine.openDurableChatEngine;
  let legacyEngine: Awaited<ReturnType<typeof openEngine>> | undefined;
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementationOnce(async (options) => {
    legacyEngine = await openEngine(options);
    return legacyEngine;
  });
  const started = Promise.withResolvers<AbortSignal>();
  const foreground = Promise.withResolvers<void>();
  const releaseForeground = Promise.withResolvers<void>();
  let contextLimitTokens = 300_000;
  let model = "fixture/offline";
  const summaries: string[] = [];
  const summaryModels: string[] = [];
  const scope = {
    cakeChatMemory: {
      preferences: () => ({ memoryViewBytes: 4_000, contextLimitTokens, instructions: "" }),
      summarize: async ({
        signal,
        onModel,
        context,
      }: Parameters<NonNullable<CakeSessionRuntimeSetup["cakeChatMemory"]>["summarize"]>[0]) => {
        onModel?.(model);
        summaryModels.push(model);
        summaries.push(context);
        if (summaries.length === 1) {
          started.resolve(signal);
          return new Promise<string>(() => undefined);
        }
        if (cutover && summaries.length === 2) {
          foreground.resolve();
          await releaseForeground.promise;
        }
        if (model === "fixture/offline") return "";
        return "Recovered important prior history";
      },
    },
  };
  const first = await f.open(undefined, undefined, scope);
  const original = "FOREGROUND_ORIGINAL ".repeat(800);
  await first.runtime.prompt(original, "prompt", [], false, ids.first);
  const signal = await started.promise;
  const before = (await first.runtime.snapshot()).usage?.cakeChatContext;
  if (!before) throw new Error("Missing context accounting");
  contextLimitTokens = before.systemTokens + 1_000;
  expect(contextLimitTokens).toBeLessThan(before.totalTokens);
  const pending = "Original pending question, including Ω";
  const followUp = "Queued follow-up must not overtake the paused turn";
  const expectFailure = expect(
    first.runtime.prompt(pending, "prompt", [], false, ids.second),
  ).rejects.toThrow("Chat is paused");
  let waiting: Promise<unknown> | undefined;
  if (cutover) {
    await foreground.promise;
    waiting = first.runtime
      .prompt(followUp, "follow-up", [], false, ids.third)
      .catch((error: unknown) => error);
    try {
      await f.waitSnapshot(first.runtime, (s) =>
        s.parts.some((part) => part.kind === "text" && part.queuedInput !== undefined),
      );
    } finally {
      releaseForeground.resolve();
    }
  }
  await expectFailure;
  expect(signal.aborted).toBe(true);
  expect(f.requests).toHaveLength(1);
  const failed = await first.runtime.snapshot();
  expect(failed.usage?.cakeChatMemoryPause).toMatchObject({
    failure: { reason: "empty-summary", model },
    fit: { limitTokens: contextLimitTokens, recovery: { kind: "prune-drop" } },
  });
  expect(failed.usage?.cakeChatMemoryPause?.fit?.totalTokens).toBeGreaterThan(contextLimitTokens);
  expect(failed.usage?.cakeChatContext?.lastSummary).toEqual(before.lastSummary);
  expect(failed.usage?.cakeChatContext?.messageTokens).toBeGreaterThanOrEqual(before.messageTokens);
  if (!legacyEngine) throw new Error("Missing isolated legacy engine");
  const engine = legacyEngine;
  const failedTask = await engine.root.commit(async (tx) => {
    const live = await tx.doc(LiveDoc, engine.root.id);
    const task = live.runFailure?.taskId;
    // Reproduce the persisted state left when a newer queue start on e13e269eb
    // had already cleared the failed run, while leaving the old blocker behind.
    if (choice === "superseded") delete live.runFailure;
    return task;
  }, BACKGROUND_CONTEXT);
  if (failedTask === undefined) throw new Error("Missing failed legacy run");
  const originalId = entryOf(failed, pending);
  const originalTodo = "00000000-0000-4000-8000-000000000777";
  if (choice === "continue")
    await engine.root.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, engine.root.id);
      doc.inputs[originalId] = { todoId: originalTodo, pending: false };
    }, BACKGROUND_CONTEXT);
  await first.close();
  if (cutover) {
    expect(await waiting).toBeInstanceOf(TurnDetachedError);
    const obsoleteSummarizer = vi.fn(async () => {
      throw new Error("must not summarize");
    });
    const openProject = () =>
      f.open(undefined, undefined, {
        ...scope,
        sessionId: projectChatSessionId(f.directory),
        cakeChatMemory: { ...scope.cakeChatMemory, summarize: obsoleteSummarizer },
      });
    const reopened = await openProject();
    const { runtime } = reopened;
    const snapshot = await runtime.snapshot();
    expect(snapshot.usage?.cakeChatMemoryPause).toBeUndefined();
    expect(runtime.retryMemory).toBeUndefined();
    expect(runtime.memoryHeal).toBeUndefined();
    expect(snapshot.usage?.projectChatPausedTurn).toEqual(
      choice === "superseded" ? undefined : { taskId: failedTask },
    );
    const decide = (action: "continue" | "stop") =>
      runtime.resolveProjectChatRecovery!({ taskId: failedTask, action });
    const queued = () => runtime.pendingMessages(true);
    expect((await queued()).items.map(({ inputId }) => inputId)).toEqual([ids.third]);
    expect(f.requests).toHaveLength(1);
    contextLimitTokens = before.systemTokens + 3_000;
    if (choice === "superseded") {
      await expect(decide("continue")).rejects.toThrow("no longer available");
      await runtime.sendQueuedMessageNow(ids.third);
      await runtime.prompt(followUp, "follow-up", [], false, ids.third);
      expect(f.requests).toHaveLength(2);
    } else {
      await expect(runtime.sendQueuedMessageNow(ids.third)).rejects.toThrow(
        "paused Project Chat turn",
      );
      await expect(runtime.compactMemory?.()).rejects.toThrow("paused Project Chat turn");
      if (choice === "stop" || choice === "stop choice") {
        if (choice === "stop choice") await decide("stop");
        else {
          await runtime.abort();
          await runtime.waitForStop?.();
        }
        await expect(decide("continue")).rejects.toThrow("no longer available");
      } else {
        const continuation = Promise.withResolvers<void>();
        f.hold(true);
        const partial = "Streaming the recovered checklist answer";
        f.answer(() => {
          continuation.resolve();
          return durableAnswer(partial);
        });
        await decide("continue");
        await continuation.promise;
        if (choice === "continue")
          await expect
            .poll(async () =>
              (await runtime.snapshot()).parts.find(
                (part) => part.kind === "text" && part.text === partial,
              ),
            )
            .toMatchObject({
              status: "streaming",
              taskFocus: { inputIds: [originalId], todoId: originalTodo, active: true },
            });
        const sent = JSON.stringify(f.requests.at(-1)?.messages);
        expect(sent).toContain(pending);
        expect(sent).not.toContain(followUp);
        expect((await queued()).items).toHaveLength(1);
        await expect(decide("continue")).rejects.toThrow("no longer available");
        if (choice === "stop active continuation") {
          await runtime.abort();
          await runtime.waitForStop?.();
        }
      }
      await reopened.close();
      f.hold(false);
      const recovered = "Answer to the same paused question";
      const following = "Answer to the later follow-up";
      const next = f.requests.length + 1;
      f.answer((index) =>
        durableAnswer(choice === "continue" && index === next ? recovered : following),
      );
      const again = await openProject();
      if (choice !== "continue") {
        expect((await again.runtime.snapshot()).queuePaused).toBe(true);
        expect(f.requests).toHaveLength(next - 1);
        await again.runtime.setQueuePaused(false);
      }
      await again.runtime.prompt(followUp, "follow-up", [], false, ids.third);
      const settled = await again.runtime.snapshot();
      expect(settled.usage?.projectChatPausedTurn).toBeUndefined();
      expect(
        settled.parts.filter(
          (part) => part.kind === "text" && part.role === "user" && part.text === pending,
        ),
      ).toHaveLength(1);
      expect(entryOf(settled, pending)).toBe(originalId);
      const replies = settled.parts.flatMap((part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        [recovered, following].includes(part.text)
          ? [part.text]
          : [],
      );
      expect(replies).toEqual(choice === "continue" ? [recovered, following] : [following]);
      expect(f.requests).toHaveLength(next + (choice === "continue" ? 1 : 0));
      if (choice === "continue") {
        expect(JSON.stringify(f.requests[next - 1]?.messages)).not.toContain(followUp);
        expect(settled.usage?.cakeChatContext?.lastSummary?.reason).toBe("topic-cutover");
      }
      await again.close();
    }
    await reopened.close();
    const storage = await openNodeSqliteStorage(runtime.sessionFile);
    try {
      const receipts = await storage.scanSubmissions(
        { conversationId: ROOT_CONVERSATION_ID },
        50,
        undefined,
        BACKGROUND_CONTEXT,
      );
      expect(receipts.items.filter(({ type }) => type === "continue")).toHaveLength(
        choice === "continue" || choice === "stop active continuation" ? 1 : 0,
      );
      expect(receipts.items.filter(({ requestId }) => requestId === ids.second)).toEqual([
        expect.objectContaining({ entry: Number(originalId) }),
      ]);
    } finally {
      await storage.close(BACKGROUND_CONTEXT);
    }
    expect(obsoleteSummarizer).not.toHaveBeenCalled();
    return;
  }
  const reopened = await f.open(undefined, undefined, scope);
  await reopened.runtime.retryMemory?.();
  expect((await reopened.runtime.snapshot()).usage?.cakeChatMemoryPause?.failure.reason).toBe(
    "empty-summary",
  );
  expect(f.requests).toHaveLength(1);
  // The summarization model chosen in the banner is the live preference Retry reads.
  model = "fixture/new-summarizer";
  const attemptsBeforeRetry = summaryModels.length;
  await reopened.runtime.retryMemory?.();
  expect(summaryModels.slice(attemptsBeforeRetry)).toEqual(
    expect.arrayContaining(["fixture/new-summarizer"]),
  );
  expect(new Set(summaryModels.slice(attemptsBeforeRetry))).toEqual(
    new Set(["fixture/new-summarizer"]),
  );
  const result = await f.waitSnapshot(
    reopened.runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.filter((part) => part.kind === "text" && part.role === "assistant").length ===
        2,
  );
  expect(result.usage?.cakeChatMemoryPause).toBeUndefined();
  expect(result.usage?.cakeChatContext?.lastSummary?.reason).toBe("limit");
  expect(
    result.parts.filter(
      (part) => part.kind === "text" && part.role === "user" && part.text === pending,
    ),
  ).toHaveLength(1);
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests[1]?.messages)).toContain("Recovered important prior history");
  expect(JSON.stringify(f.requests[1]?.messages)).toContain(pending);
});

async function storedRootEntries(database: string) {
  const storage = await openNodeSqliteStorage(database);
  try {
    const page = await storage.scanEntries(
      { conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
      200,
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(page.next).toBeUndefined();
    return page.items;
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
}

it.each(["advertised", "index-only", "unreadable", "manual reset"] as const)(
  "cuts over existing Project Chat once with %s legacy summaries",
  async (source) => {
    const f = await fixture();
    f.warmCache();
    const readLeads = vi.spyOn(projectCutover, "readLegacyProjectLeads");
    if (source === "unreadable")
      readLeads.mockRejectedValueOnce(new Error("fixture legacy read failed"));
    let legacyEngine:
      | Awaited<ReturnType<typeof durableChatEngine.openDurableChatEngine>>
      | undefined;
    const openEngine = durableChatEngine.openDurableChatEngine;
    vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementationOnce(async (options) => {
      const engine = await openEngine(options);
      legacyEngine = engine;
      return engine;
    });
    // Global Cake Chat is the production writer of the same legacy schema and handoff.
    // Seed it in an isolated database, then open that database as an existing Project Chat.
    const path = join(f.directory, "pre-topic-project");
    let contextLimitTokens = 40_000;
    const preferences = () => ({ memoryViewBytes: 2_400, instructions: "", contextLimitTokens });
    const legacySummary = `Cinder routing leads for archive lookup. ${"summary-only wording ".repeat(22)}`;
    const legacy = await f.open(undefined, undefined, {
      sessionDir: path,
      cakeChatMemory: { preferences, summarize: async () => legacySummary },
    });
    const original = `Old untagged Cinder port 4417. ${"Long original, not summary prose. ".repeat(130).trimEnd()}`;
    const oldReply = "Exact old answer: Cinder port is 4417.";
    f.answer(() => durableAnswer(oldReply));
    await legacy.runtime.prompt(original, "prompt", []);
    const entryId = entryOf(await legacy.runtime.snapshot(), original);
    await legacy.runtime.prompt("File this Cinder handoff", "prompt", []);
    await legacy.runtime.prompt("Finish the old Cinder notes", "prompt", []);
    if (source === "index-only") {
      if (!legacyEngine) throw new Error("Missing legacy engine");
      expect((await legacyEngine.index(new AbortController().signal)).text).toContain(
        "Cinder routing leads",
      );
    } else await legacy.runtime.compactMemory?.();
    const database = legacy.runtime.sessionFile;
    await legacy.close();
    const before = await storedRootEntries(database);
    const legacyNodes = before.filter(({ kind }) => kind === "cake.chat-memory-node/v1");
    expect(legacyNodes.length).toBeGreaterThan(0);
    expect(JSON.stringify(legacyNodes)).toContain("Cinder routing leads");

    const sessionId = projectChatSessionId(f.directory);
    const summarize = vi.fn(async () => {
      throw new Error("must not run retired summary work");
    });
    const scope = { sessionId, sessionDir: path, cakeChatMemory: { preferences, summarize } };
    const first = await f.open(undefined, undefined, scope);
    expect(readLeads).not.toHaveBeenCalled();
    if (source === "advertised") {
      contextLimitTokens = 1;
      const requests = f.requests.length;
      await expect(
        first.runtime.prompt("This cannot fit", "prompt", [], false, ids.third),
      ).rejects.toThrow(/system prompt/i);
      expect(f.requests).toHaveLength(requests);
      expect(readLeads).not.toHaveBeenCalled();
      contextLimitTokens = 40_000;
    }
    if (source === "manual reset") {
      await first.runtime.compactMemory?.();
      expect(readLeads).toHaveBeenCalledTimes(1);
    }
    const entered = Promise.withResolvers<void>();
    const input = "Continue our Cinder routing discussion";
    f.answer(() => {
      entered.resolve();
      return durableAnswer("Settled after reopen");
    });
    f.hold(true);
    const detached = first.runtime
      .prompt(input, "prompt", [], false, ids.first)
      .catch((error: unknown) => error);
    await entered.promise;
    const firstRequest = f.requests.at(-1)!;
    const leads = (messages: readonly Context["messages"][number][]) =>
      messages.flatMap((message) =>
        message.role === "user" && typeof message.content === "string"
          ? [
              ...message.content.matchAll(
                /<legacy-project-recall>\n([^\n]*)\n<\/legacy-project-recall>/g,
              ),
            ].map((match) => match[1])
          : [],
      );
    const capsule = leads(firstRequest.messages);
    if (source === "unreadable") expect(capsule).toEqual([]);
    else {
      expect(capsule).toHaveLength(1);
      const imported = JSON.parse(capsule[0]!);
      expect(imported).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: expect.stringContaining("Cinder routing leads") }),
        ]),
      );
      expect(imported.length).toBeLessThanOrEqual(4);
      expect(imported.every(({ text }: { text: string }) => text.length <= 300)).toBe(true);
    }
    expect(JSON.stringify(firstRequest.messages)).not.toContain("<chat>\\n");
    expect(getSystemMessageText(getCurrentSystemMessage(firstRequest.messages)!)).not.toMatch(
      /\bzoom\b/i,
    );
    expect(topicDirectory(firstRequest.messages).flatMap(({ active }) => active ?? [])).toEqual([]);
    await first.close();
    expect(await detached).toBeInstanceOf(TurnDetachedError);

    f.hold(false);
    const reopened = await f.open(undefined, undefined, scope);
    await reopened.runtime.prompt(input, "prompt", [], false, ids.first);
    expect(leads(f.requests.at(-1)!.messages)).toEqual(capsule);
    expect(readLeads).toHaveBeenCalledTimes(1);
    expect((await reopened.runtime.snapshot()).usage?.cakeChatContext?.lastSummary?.reason).toBe(
      source === "manual reset" ? "manual" : "topic-cutover",
    );
    await reopened.runtime.compactMemory?.();
    const next = f.requests.length + 1;
    f.answer((index) =>
      index === next
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "old-search",
              name: "archive_search",
              arguments: { query: "Old untagged Cinder port 4417", role: "user" },
            },
            {
              type: "toolCall",
              id: "old-read",
              name: "archive_read",
              arguments: { entryId: Number(entryId) },
            },
            {
              type: "toolCall",
              id: "no-synthetic",
              name: "archive_search",
              arguments: { query: "summary-only wording", role: "user" },
            },
          ])
        : durableAnswer("Verified in the original."),
    );
    await reopened.runtime.prompt("Verify the Cinder port in the original", "prompt", []);
    const request = f.requests.at(-1)!;
    expect(leads(request.messages)).toEqual([]);
    const results = Object.fromEntries(
      request.messages.flatMap((message) =>
        message.role === "toolResult"
          ? [
              [
                message.toolCallId,
                JSON.parse(
                  message.content
                    .filter((block) => block.type === "text")
                    .map((block) => block.text)
                    .join(""),
                ),
              ],
            ]
          : [],
      ),
    );
    expect(results["old-search"].matches).toEqual([
      expect.objectContaining({
        entryId: Number(entryId),
        ref: messageReference(sessionId, entryId),
      }),
    ]);
    expect(results["old-read"]).toMatchObject({
      entryId: Number(entryId),
      text: original.slice(0, 4_000),
      nextOffset: 4_000,
    });
    expect(results["no-synthetic"].matches).toEqual([]);
    await reopened.close();
    const after = await storedRootEntries(database);
    const originals = before.filter(({ kind }) =>
      ["pi.user", "pi.assistant", "pi.tool-result"].includes(kind),
    );
    expect(after.filter(({ id }) => originals.some((entry) => entry.id === id))).toEqual(originals);
    expect(after.filter(({ kind }) => kind === "cake.chat-memory-node/v1")).toEqual(legacyNodes);
    expect(after.flatMap(({ model }) => leads(model ?? []))).toEqual(capsule);
    expect(summarize).not.toHaveBeenCalled();
    expect(readLeads).toHaveBeenCalledTimes(1);
  },
);

it("uses production SQLite, existing credentials and exact originals across reopen", async () => {
  const f = await fixture();
  const original = `ANCIENT_DETAIL ${"original words ".repeat(200)}`;
  f.answer(() => durableAnswer(original));
  const first = await f.open();
  await first.runtime.prompt("Remember this", "prompt", [], true, ids.first);
  expect(f.keys).toEqual(["fixture-key"]);
  expect(JSON.stringify(f.requests[0])).not.toContain("cake-input-presentation");
  const offered = f.requests[0]?.messages.flatMap((message) =>
    message.role === "system" ? (message.toolsAdded ?? []) : [],
  );
  const zoomParameters = offered?.find((tool) => tool.name === "zoom")?.parameters as
    | { required?: string[]; properties?: Record<string, unknown> }
    | undefined;
  expect(zoomParameters?.required).toEqual(["id", "n"]);
  expect(Object.keys(zoomParameters?.properties ?? {})).toEqual(["id", "n", "offset", "maxChars"]);
  expect(JSON.stringify(f.requests[0])).toContain(
    JSON.stringify(durableArchiveRecallInstructions(CAKE_CHAT_SESSION_ID)).slice(1, -1),
  );
  expect(offered?.map((tool) => tool.name)).toEqual([
    "cake",
    "zoom",
    "memory_repair",
    "date",
    "archive_search",
    "archive_read",
    "read",
    "bash",
    // Global Cake Chat offers guarded non-project edit/write; Project Chat does not.
    "edit",
    "write",
    "mcp",
  ]);
  expect(
    (await first.runtime.snapshot()).parts.some(
      (part) => part.kind === "text" && part.role === "user" && part.renderAs === "markdown",
    ),
  ).toBe(true);
  const liveSummary = await f.serviceRuntime.runPromise(f.service.catalogEntry(f.sessionDir));
  const livePreview = await f.serviceRuntime.runPromise(
    f.service.inspect(f.sessionDir, CAKE_CHAT_SESSION_ID),
  );
  expect(liveSummary?.messageCount).toBe(2);
  await first.close();
  const before = f.requests.length;
  expect(await f.serviceRuntime.runPromise(f.service.catalogEntry(f.sessionDir))).toEqual(
    liveSummary,
  );
  const preview = await f.serviceRuntime.runPromise(
    f.service.inspect(f.sessionDir, CAKE_CHAT_SESSION_ID),
  );
  expect(preview).toEqual(livePreview);
  expect(JSON.stringify(preview.parts)).toContain(original);
  expect(f.requests).toHaveLength(before);
  f.answer((index) =>
    index === before + 1
      ? durableAnswer("", [
          { type: "toolCall", id: "zoom-original", name: "zoom", arguments: { id: 1, n: 1 } },
        ])
      : durableAnswer("Done"),
  );
  const second = await f.open();
  await second.runtime.prompt("Remember this", "prompt", [], true, ids.first);
  expect(f.requests).toHaveLength(before);
  await second.runtime.prompt("Open the exact original", "prompt", [], false, ids.second);
  expect(JSON.stringify(f.requests[before])).not.toContain(original);
  expect(JSON.stringify(f.requests[before + 1])).toContain(original);
  const snapshot = await second.runtime.snapshot();
  expect(snapshot.sessionFile).toMatch(/coordinator\.sqlite$/);
  expect(
    snapshot.parts.filter((part) => part.kind === "text" && part.role === "user"),
  ).toHaveLength(2);
});

it("retrieves a large dialogue original to its tail across bounded Zoom pages through the SDK loop", async () => {
  const f = await fixture();
  // Exceeds both SDK output limits; control characters also exercise JSON expansion.
  const original = `HEAD_MARK\n${"\u0000".repeat(9_000)}${"\n界😀".repeat(12_000)}\nTAIL_MARK`;
  expect(Buffer.byteLength(original)).toBeGreaterThan(50 * 1024);
  expect(original.split("\n").length).toBeGreaterThan(2_000);
  f.answer(() => durableAnswer(original));
  const first = await f.open();
  await first.runtime.prompt("Keep this original", "prompt", [], false, ids.first);
  await first.close();
  const before = f.requests.length;
  const Page = Schema.Struct({
    id: Schema.Number,
    n: Schema.Number,
    entryId: Schema.Number,
    text: Schema.String,
    offset: Schema.Number,
    totalChars: Schema.Number,
    nextOffset: Schema.NullOr(Schema.Number),
  });
  const pages: Array<Schema.Schema.Type<typeof Page>> = [];
  const outputs: string[] = [];
  f.answer((index) => {
    let offset = 0;
    if (index > before + 1) {
      const result = f.requests
        .at(-1)
        ?.messages.findLast(
          (message) => message.role === "toolResult" && message.toolName === "zoom",
        );
      if (result?.role !== "toolResult") throw new Error("Missing SDK Zoom result");
      const output = result.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("");
      outputs.push(output);
      const page = Schema.decodeUnknownSync(Page)(JSON.parse(output));
      pages.push(page);
      if (page.nextOffset === null || pages.length > 30) return durableAnswer("Read the tail");
      offset = page.nextOffset;
    }
    return durableAnswer("", [
      {
        type: "toolCall",
        id: `zoom-page-${pages.length}`,
        name: "zoom",
        arguments: { id: 1, n: 1, offset },
      },
    ]);
  });
  const reopened = await f.open();
  await reopened.runtime.prompt(
    "Retrieve the complete saved original",
    "prompt",
    [],
    false,
    ids.second,
  );
  expect(JSON.stringify(f.requests[before])).not.toContain("TAIL_MARK");
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.at(-1)?.nextOffset).toBeNull();
  expect(pages.at(-1)?.text).toContain("TAIL_MARK");
  const combined = pages.map((page) => page.text).join("");
  expect(combined.slice(combined.indexOf("talk: ") + 6)).toBe(original);
  for (const [index, page] of pages.entries()) {
    expect(page).toMatchObject({
      id: 1,
      n: 1,
      entryId: pages[0]?.entryId,
      totalChars: combined.length,
    });
    expect(page.offset).toBe(index === 0 ? 0 : pages[index - 1]?.nextOffset);
    expect(page.text.length).toBeLessThanOrEqual(8_000);
  }
  for (const output of outputs) {
    expect(Buffer.byteLength(output)).toBeLessThan(50 * 1024);
    expect(output.split("\n").length).toBeLessThan(2_000);
  }
});

it.each(["global", "project"])(
  "permanent %s chat recovery does not wake an idle chat or replay its completed input",
  async (kind) => {
    const f = await fixture();
    const scope =
      kind === "global"
        ? undefined
        : {
            sessionId: projectChatSessionId("/idle-project"),
            sessionDir: join(f.directory, "idle-project-chat"),
          };
    const first = await f.open(undefined, undefined, scope);
    await first.runtime.prompt("Completed assignment", "prompt", [], false, ids.first);
    const original = textParts(await first.runtime.snapshot());
    expect(original.map((part) => part.text)).toEqual(["Completed assignment", "Done"]);
    await first.close();
    const before = f.requests.length;

    const reopened = await f.open(undefined, undefined, scope);
    const snapshot = await reopened.runtime.snapshot();
    expect(snapshot.streaming).toBe(false);
    expect(await reopened.runtime.pendingMessages()).toMatchObject({ items: [] });
    expect(textParts(snapshot)).toEqual(original);
    expect(f.requests).toHaveLength(before);
    // Close drains the resumed Harness, proving there was no latent generation task.
    await reopened.close();
    expect(f.requests).toHaveLength(before);

    const next = await f.open(undefined, undefined, scope);
    await next.runtime.prompt("New user input", "prompt", [], false, ids.second);
    expect(f.requests).toHaveLength(before + 1);
    expect(
      textParts(await next.runtime.snapshot())
        .filter((part) => part.role === "user")
        .map((part) => part.text),
    ).toEqual(["Completed assignment", "New user input"]);
  },
);

it("Stop preserves the inbox; send-now retains reference-only attachments and Markdown without image payloads", async () => {
  const f = await fixture();
  f.hold(true);
  const { runtime } = await f.open();
  const active = runtime
    .prompt("Hold", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const one = runtime
    .prompt("One", "follow-up", [], false, ids.second)
    .catch((error: unknown) => error);
  const two = runtime
    .prompt(
      "Two",
      "follow-up",
      [{ kind: "input", id: ids.first, name: "sample.png", mimeType: "image/png", byteLength: 6 }],
      true,
      ids.third,
    )
    .catch((error: unknown) => error);
  await f.waitSnapshot(
    runtime,
    (snapshot) =>
      snapshot.parts.filter((part) => part.kind === "text" && part.queuedInput).length === 2,
  );
  await runtime.reorderPendingMessage({ itemId: ids.second, position: 2 });
  expect((await runtime.pendingMessages()).items.map((item) => item.itemId)).toEqual([
    ids.third,
    ids.second,
  ]);
  await runtime.abort();
  expect(await active).toBeInstanceOf(Error);
  expect((await runtime.pendingMessages()).items).toHaveLength(2);
  const held = (await runtime.snapshot()).parts.find(
    (part) => part.kind === "text" && part.queuedInput?.itemId === ids.third,
  );
  expect(held).toMatchObject({
    queuedInput: {
      text: "Two",
      renderUserMessageAsMarkdown: true,
      attachments: [{ kind: "input", name: "sample.png", id: ids.first }],
    },
  });
  f.hold(false);
  await runtime.sendQueuedMessageNow(`queued-${ids.third}`);
  expect(await two).toBeUndefined();
  expect(await one).toBeUndefined();
  const snapshot = await runtime.snapshot();
  expect(
    snapshot.parts
      .filter((part) => part.kind === "text" && part.role === "user")
      .map((part) => (part.kind === "text" ? part.text : "")),
  ).toEqual(["Hold", "Two", "One"]);
  expect(JSON.stringify(f.requests[1])).not.toContain("c2FtcGxl");
  expect(JSON.stringify(f.requests[1])).toContain(ids.first);
});

it("permanent chat recovery retains a stopped run and its queued input without waking it", async () => {
  const f = await fixture();
  f.hold(true);
  const first = await f.open();
  const active = first.runtime
    .prompt("Stop this task", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const queued = first.runtime
    .prompt("Retain this queued input", "follow-up", [], false, ids.second)
    .catch((error: unknown) => error);
  await f.waitSnapshot(first.runtime, (snapshot) =>
    snapshot.parts.some((part) => part.kind === "text" && part.queuedInput?.itemId === ids.second),
  );
  await first.runtime.abort();
  expect(await active).toBeInstanceOf(Error);
  expect((await first.runtime.pendingMessages()).items).toHaveLength(1);
  await first.close();
  await queued;
  const before = f.requests.length;
  f.hold(false);

  const reopened = await f.open();
  const snapshot = await reopened.runtime.snapshot();
  expect(snapshot.streaming).toBe(false);
  expect((await reopened.runtime.pendingMessages()).items).toMatchObject([
    { itemId: ids.second, text: "Retain this queued input" },
  ]);
  expect(f.requests).toHaveLength(before);
  await reopened.close();
  expect(f.requests).toHaveLength(before);
});

it("restart resumes a placed run and a linked worker continuation without resubmission or duplicate originals", async () => {
  const f = await fixture();
  f.hold(true);
  const first = await f.open();
  const active = first.runtime
    .prompt("Continue after restart", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const workerReport = {
    handleId: ids.third,
    task: "Review project",
    status: "complete",
    resolvedModel: {
      requested: "utility",
      source: "utility",
      provider: "openai",
      modelId: "fixture",
      thinkingLevel: "off",
      fallbacks: [],
    },
    fastMode: false,
    streaming: false,
    parts: [
      {
        id: "worker-result",
        kind: "text",
        role: "assistant",
        status: "complete",
        text: "[WORKER_RESULT](cake://session/worker?message=commit)",
      },
    ],
    usage: { cost: 0.25 },
  };
  const completionId = "4372db14-b078-4fa3-9ffb-92483aca180b";
  const report = first.runtime.notifySubagentCompletion!(workerReport, completionId).catch(
    (error: unknown) => error,
  );
  await f.waitSnapshot(first.runtime, (snapshot) =>
    snapshot.parts.some(
      (part) => part.kind === "text" && part.queuedInput && part.text.includes("WORKER_RESULT"),
    ),
  );
  const queuedReport = (await first.runtime.snapshot()).parts.find(
    (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
  );
  expect(queuedReport).toMatchObject({
    subagentReport: { handleId: ids.third, task: "Review project", status: "complete" },
    deliveryState: "queued",
  });
  await first.close();
  await active;
  await report;
  const requests = f.requests.length;
  await f.serviceRuntime.runPromise(f.service.inspect(f.sessionDir, CAKE_CHAT_SESSION_ID));
  expect(f.requests).toHaveLength(requests);
  f.hold(false);
  const second = await f.open();
  const settled = await f.waitSnapshot(
    second.runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.some(
        (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
      ),
  );
  expect(settled.parts.filter((part) => part.kind === "text" && part.role === "user")).toHaveLength(
    2,
  );
  expect(
    settled.parts.filter(
      (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
    ),
  ).toHaveLength(1);
  expect(settled.parts.find((part) => part.kind === "text" && part.subagentReport)?.kind).toBe(
    "text",
  );
  expect(JSON.stringify(f.requests.at(-1))).toContain("WORKER_RESULT");
  expect(JSON.stringify(f.requests.at(-1))).toContain(ids.third);
  const reportText = f.requests
    .at(-1)
    ?.messages.flatMap((message) =>
      message.role === "user"
        ? typeof message.content === "string"
          ? [message.content]
          : message.content.flatMap((block) => (block.type === "text" ? [block.text] : []))
        : [],
    )
    .join("\n");
  expect(reportText).toContain('"cost":0.25');
  const requestCount = f.requests.length;
  await second.runtime.notifySubagentCompletion!(workerReport, completionId);
  expect(f.requests).toHaveLength(requestCount);
  const retried = await second.runtime.snapshot();
  expect(
    retried.parts.filter(
      (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
    ),
  ).toHaveLength(1);
});

it("closing under a placed run detaches its prompt without failing it, and the reopened chat answers that input", async () => {
  const f = await fixture();
  f.hold(true);
  const first = await f.open();
  const active = first.runtime
    .prompt("Answer after reopen", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  await first.close();
  // Storage still owns the placed input: this is not the request's outcome.
  expect(await active).toBeInstanceOf(TurnDetachedError);
  f.hold(false);
  const second = await f.open();
  // Restart recovery resubmits the same input ID and receives the run's real result.
  await second.runtime.prompt("Answer after reopen", "prompt", [], false, ids.first);
  expect(f.results.at(-1)).toMatchObject({ stopReason: "stop", text: "Done" });
  const parts = (await second.runtime.snapshot()).parts;
  expect(
    parts.filter(
      (part) => part.kind === "text" && part.role === "user" && part.text === "Answer after reopen",
    ),
  ).toHaveLength(1);
});

it("cancels only queued inputs and warm-cache steering continues without a fresh memory reset", async () => {
  const f = await fixture();
  f.warmCache();
  f.hold(true);
  const { runtime } = await f.open();
  const active = runtime.prompt("Original question", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const cancelled = runtime
    .prompt("Cancel this", "follow-up", [], false, ids.second)
    .catch((error: unknown) => error);
  const redirect = runtime.prompt("Redirect this run", "follow-up", [], false, ids.third);
  await f.waitSnapshot(
    runtime,
    (snapshot) =>
      snapshot.parts.filter((part) => part.kind === "text" && part.queuedInput).length === 2,
  );
  await runtime.removeQueuedMessage(`queued-${ids.second}`);
  expect(await cancelled).toBeInstanceOf(Error);
  await runtime.steerQueuedMessage(`queued-${ids.third}`);
  f.hold(false);
  f.finishes[0]!();
  await active;
  await redirect;
  const text = JSON.stringify(f.requests[1]);
  expect(text).toContain("Original question");
  expect(text).toContain("Redirect this run");
  expect(text).not.toContain("user: Original question");
  await expect(runtime.removeQueuedMessage(`queued-${ids.third}`)).rejects.toThrow();
});

it("closing during slow summarization preserves the accepted request checkpoint for restart", async () => {
  const f = await fixture();
  const summaryStarted = Deferred.makeUnsafe<void>();
  const blocked = Deferred.makeUnsafe<string>();
  f.summarize.mockImplementation(({ signal }) => {
    Effect.runSync(Deferred.succeed(summaryStarted, undefined));
    return Effect.runPromise(Deferred.await(blocked), { signal });
  });
  const first = await f.open();
  await first.runtime.prompt("LARGE_ORIGINAL ".repeat(100), "prompt", [], false, ids.first);
  const pending = first.runtime
    .prompt("Accepted before slow preparation", "prompt", [], false, ids.second)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(summaryStarted));
  await f.waitSnapshot(first.runtime, (snapshot) =>
    snapshot.parts.some(
      (part) => part.kind === "text" && part.text === "Accepted before slow preparation",
    ),
  );
  await first.close();
  await pending;
  f.summarize.mockResolvedValue("user: large original retained; zoom for exact detail");
  const second = await f.open();
  const settled = await f.waitSnapshot(
    second.runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.filter((part) => part.kind === "text" && part.role === "assistant").length ===
        2,
  );
  expect(
    settled.parts.filter(
      (part) => part.kind === "text" && part.text === "Accepted before slow preparation",
    ),
  ).toHaveLength(1);
  expect(f.requests).toHaveLength(2);
});

it("does not replay a session-creation mutation interrupted after its external side effect", async () => {
  const f = await fixture();
  const invoked = Deferred.makeUnsafe<void>();
  const blocked = Deferred.makeUnsafe<never>();
  const invoke = vi.fn<NonNullable<CakeSessionRuntimeSetup["globalControl"]>["invoke"]>(
    (_input, signal) => {
      // The worker exists externally, but its tool result has not reached SQLite yet.
      Effect.runSync(Deferred.succeed(invoked, undefined));
      return Effect.runPromise(Deferred.await(blocked), { signal });
    },
  );
  const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
    tools: [
      {
        command: "sessions.create",
        topic: "sessions",
        summary: "Create a Project Session",
        parameters: {
          type: "object",
          properties: {
            projectPath: { type: "string" },
            name: { type: "string" },
            initialPrompt: { type: "string" },
          },
          required: ["projectPath", "name", "initialPrompt"],
          additionalProperties: false,
        },
      },
    ],
    invoke,
  };
  f.answer((index) =>
    index === 1
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "spawn-once",
            name: "cake",
            arguments: {
              command: "sessions.create",
              input: { projectPath: "/project", name: "Worker", initialPrompt: "Execute the task" },
            },
          },
        ])
      : durableAnswer("Recovered without respawning"),
  );
  const first = await f.open(control);
  const pending = first.runtime
    .prompt("Create one worker", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(invoked));
  await first.close();
  await pending;
  const second = await f.open(control);
  const snapshot = await f.waitSnapshot(second.runtime, (value) => !value.streaming);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(
    snapshot.parts.filter((part) => part.kind === "text" && part.text === "Create one worker"),
  ).toHaveLength(1);
});

const partTexts = (parts: ConversationSnapshot["parts"]) =>
  parts.flatMap((part) => (part.kind === "text" ? [{ role: part.role, text: part.text }] : []));
const textParts = (snapshot: ConversationSnapshot) => partTexts(snapshot.parts);
/** Side chats display the parent's inherited originals (originalHistory) above their own dialogue. */
const sideTextParts = (parts: ConversationSnapshot["parts"]) => ({
  inherited: partTexts(parts.filter((part) => part.originalHistory)),
  own: partTexts(parts.filter((part) => !part.originalHistory)),
});
const entryOf = (snapshot: ConversationSnapshot, text: string) => {
  const part = snapshot.parts.find(
    (candidate) => candidate.kind === "text" && candidate.text === text,
  );
  if (part?.kind !== "text" || part.entryId === undefined) throw new Error(`No entry for ${text}`);
  return part.entryId;
};

it("forks a side chat from Cake Chat's exact provider context and leaves Cake Chat untouched", async () => {
  const f = await fixture();
  f.answer((index) =>
    index === 1
      ? durableAnswer("", [
          { type: "toolCall", id: "read-1", name: "read", arguments: { path: "missing.txt" } },
        ])
      : index === 2
        ? durableAnswer("First answer")
        : index === 3
          ? durableAnswer("Second answer")
          : index === 4
            ? durableAnswer("Side answer")
            : durableAnswer("Third answer"),
  );
  const { runtime } = await f.open();
  await runtime.prompt("First question", "prompt", [], false, ids.first);
  await runtime.prompt("Second question", "prompt", [], false, ids.second);
  // Finish the parent's background summaries before comparing its complete usage
  // and summary count on either side of the fork.
  await vi.waitFor(async () =>
    expect((await runtime.snapshot()).usage?.cakeChatContext?.memoryProgress).toBeUndefined(),
  );
  const before = await runtime.snapshot();
  const summaries = f.summarize.mock.calls.length;

  // Anchored at a user message whose reply needed a tool round: the fork lands on the
  // completed reply, never on a dangling tool call.
  const fork = await runtime.fork(entryOf(before, "First question"), "Side chat");
  expect(fork.sessionId).toMatch(/:side-chat:\d+$/);
  const side = await f.openSideChat(fork.sessionId);
  const inherited = [
    { role: "user", text: "First question" },
    { role: "assistant", text: "First answer" },
  ];
  expect(sideTextParts((await side.runtime.snapshot()).parts)).toEqual({ inherited, own: [] });
  await side.runtime.prompt("Side question", "prompt", [], false, ids.first);

  // The fork's first request extends Cake Chat's last request for that exchange
  // byte-for-byte: same system prompt, offered tools, memory view and tool round.
  const parent = f.requests[1]!;
  const forked = f.requests[3]!;
  expect(forked.systemPrompt).toEqual(parent.systemPrompt);
  expect(forked.tools).toEqual(parent.tools);
  expect(forked.messages.slice(0, parent.messages.length)).toEqual(parent.messages);
  const [reply, question, ...rest] = forked.messages.slice(parent.messages.length);
  expect(rest).toEqual([]);
  expect(reply).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: "First answer" }],
  });
  expect(JSON.stringify(question)).toContain("Side question");
  expect(JSON.stringify(question)).toContain("<cake-side-chat>");
  expect(JSON.stringify(forked)).not.toContain("Second question");
  expect(JSON.stringify(forked)).not.toContain("cake-input-presentation");

  // The side chat shows inherited originals up to the fork point, then its own exchange
  // without the model-only note.
  expect(sideTextParts((await side.runtime.snapshot()).parts)).toEqual({
    inherited,
    own: [
      { role: "user", text: "Side question" },
      { role: "assistant", text: "Side answer" },
    ],
  });
  const preview = await f.serviceRuntime.runPromise(f.service.inspectSideChat(fork.sessionId));
  expect(
    preview?.parts
      .filter((part) => !part.originalHistory)
      .map((part) => part.kind === "text" && part.text),
  ).toEqual(["Side question", "Side answer"]);

  // Cake Chat's transcript, queue, usage and memory never see the side chat.
  const after = await runtime.snapshot();
  expect(after.parts).toEqual(before.parts);
  expect(after.usage).toEqual(before.usage);
  expect(await runtime.pendingMessages()).toEqual({ items: [] });
  expect(f.summarize.mock.calls.length).toBe(summaries);
  await runtime.prompt("Third question", "prompt", [], false, ids.third);
  const next = JSON.stringify(f.requests[4]);
  expect(next).toContain("Second answer");
  expect(next).not.toContain("Side question");
  expect(next).not.toContain("Side answer");
  expect(next).not.toContain("<cake-side-chat>");
  expect(JSON.stringify(f.summarize.mock.calls)).not.toContain("Side answer");
  expect(sideTextParts((await side.runtime.snapshot()).parts).own).toHaveLength(2);
});

it("keeps side-chat forks across restart and inherits declared Cake controls", async () => {
  const f = await fixture();
  const invoke = vi.fn<NonNullable<CakeSessionRuntimeSetup["globalControl"]>["invoke"]>(
    async () => ({ ok: true }),
  );
  f.answer((index) =>
    index === 1
      ? durableAnswer("Parent answer")
      : index === 2
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "cake-1",
              name: "cake",
              arguments: {
                command: "sessions.send",
                input: { sessionId: CAKE_CHAT_SESSION_ID, text: "Message parent" },
              },
            },
          ])
        : durableAnswer(index === 3 ? "Side answer" : "Later side answer"),
  );
  const controls = {
    tools: backendAgentTools().filter((tool) => tool.command === "sessions.send"),
    invoke,
  };
  const first = await f.open(controls);
  await first.runtime.prompt("Parent question", "prompt", [], false, ids.first);
  const parentParts = (await first.runtime.snapshot()).parts;
  const fork = await first.runtime.fork(
    entryOf(await first.runtime.snapshot(), "Parent answer"),
    "Side chat",
  );
  const side = await f.openSideChat(fork.sessionId, undefined, controls);
  await side.runtime.prompt("Message parent", "prompt", [], false, ids.first);
  // A reply without tool rounds leaves only Cake Chat's run reset before the fork point;
  // the fork still repeats that request exactly instead of re-sending the system prompt.
  const parent = f.requests[0]!;
  const forked = f.requests[1]!;
  expect(forked.messages.slice(0, parent.messages.length)).toEqual(parent.messages);
  expect(forked.messages.slice(parent.messages.length).map((message) => message.role)).toEqual([
    "assistant",
    "user",
  ]);
  // Session-keyed provider caches see the same identity as Cake Chat.
  expect(f.providerSessions[1]).toBe(f.providerSessions[0]);
  expect(invoke).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "sessions.send",
      arguments: { sessionId: CAKE_CHAT_SESSION_ID, text: "Message parent" },
    }),
    expect.any(AbortSignal),
  );
  expect(f.requests[2]!.messages).toContainEqual(
    expect.objectContaining({
      role: "toolResult",
      toolName: "cake",
      content: expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringMatching(/"ok"\s*:\s*true/),
        }),
      ]),
    }),
  );
  await side.close();
  await first.close();

  const second = await f.open(controls);
  expect((await second.runtime.snapshot()).parts).toEqual(parentParts);
  const reopened = await f.openSideChat(fork.sessionId, undefined, controls);
  const reopenedSnapshot = await reopened.runtime.snapshot();
  expectPiProjection(reopenedSnapshot);
  const reopenedText = sideTextParts(reopenedSnapshot.parts);
  expect(reopenedText.inherited).toEqual([
    { role: "user", text: "Parent question" },
    { role: "assistant", text: "Parent answer" },
  ]);
  expect(reopenedText.own.filter((part) => part.text !== "")).toEqual([
    { role: "user", text: "Message parent" },
    { role: "assistant", text: "Side answer" },
  ]);
  await reopened.runtime.prompt("Follow up", "prompt", [], false, ids.second);
  const followUp = JSON.stringify(f.requests[3]);
  expect(followUp).toContain("Parent answer");
  expect(followUp).toContain("Side answer");
  // The orientation note is sent once, with the first side-chat input.
  expect(followUp.split("<cake-side-chat>")).toHaveLength(2);
  expect((await second.runtime.snapshot()).parts).toEqual(parentParts);
});

it("rejects side-chat forks from a message without a completed reply", async () => {
  const f = await fixture();
  f.hold(true);
  const { runtime } = await f.open();
  const pending = runtime.prompt("Still running", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const snapshot = await f.waitSnapshot(runtime, (value) =>
    value.parts.some(
      (part) => part.kind === "text" && part.text === "Still running" && part.entryId,
    ),
  );
  await expect(runtime.fork(entryOf(snapshot, "Still running"), "Side chat")).rejects.toThrow(
    "has no completed reply",
  );
  await expect(runtime.fork("999999", "Side chat")).rejects.toThrow("no longer available");
  f.hold(false);
  f.finishes[0]!();
  await pending;
});

it.each(["global", "project"] as const)(
  "keeps %s Cake Chat committed sequential tools live and restores Pi durations on reload",
  async (scope) => {
    const f = await fixture();
    const entered = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
    const release = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
    let call = 0;
    const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
      tools: [
        {
          command: "sessions.list",
          topic: "sessions",
          summary: "List sessions",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
      invoke: async (_input, signal) => {
        const index = call++;
        Effect.runSync(Deferred.succeed(entered[index]!, undefined));
        await Effect.runPromise(Deferred.await(release[index]!), { signal });
        return { sessions: [] };
      },
    };
    f.answer((index) =>
      index === 2
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "parity",
              name: "cake",
              arguments: { command: "sessions.list", input: {} },
            },
            {
              type: "toolCall",
              id: "audit",
              name: "cake",
              arguments: { command: "sessions.list", input: {} },
            },
            scope === "global"
              ? { type: "toolCall", id: "recall", name: "zoom", arguments: { id: 0, n: 1 } }
              : {
                  type: "toolCall",
                  id: "recall",
                  name: "archive_search",
                  arguments: { query: "Seed original evidence" },
                },
          ])
        : durableAnswer("Done"),
    );
    const location =
      scope === "project"
        ? {
            sessionId: projectChatSessionId(f.directory),
            sessionDir: join(f.directory, "project-chat"),
          }
        : undefined;
    const first = await f.open(control, undefined, location);
    await first.runtime.prompt("Seed original evidence", "prompt", [], false, ids.second);
    f.hold(true);
    const pending = first.runtime.prompt("Check sessions", "prompt", [], false, ids.first);
    await Effect.runPromise(Deferred.await(f.started));
    const tools = (snapshot: ConversationSnapshot) =>
      snapshot.parts.filter((part) => part.kind === "tool");
    const streamed = await f.waitSnapshot(
      first.runtime,
      (snapshot) => tools(snapshot).length === 3,
    );
    expect(tools(streamed).map((part) => part.state)).toEqual(["running", "running", "running"]);
    f.hold(false);
    f.finishes[1]!();
    await Effect.runPromise(Deferred.await(entered[0]!));
    const blocked = await first.runtime.snapshot();
    expect(blocked.streaming).toBe(true);
    expect(tools(blocked)).toMatchObject([
      { id: "tool-parity", state: "running", startedAt: expect.any(Number) },
      { id: "tool-audit", state: "running", startedAt: null },
      { id: "tool-recall", state: "running", startedAt: null },
    ]);
    expect(call).toBe(1);
    Effect.runSync(Deferred.succeed(release[0]!, undefined));
    await Effect.runPromise(Deferred.await(entered[1]!));
    expect(tools(await first.runtime.snapshot())).toMatchObject([
      { state: "success", durationMs: expect.any(Number) },
      { state: "running", startedAt: expect.any(Number) },
      { state: "running", startedAt: null },
    ]);
    Effect.runSync(Deferred.succeed(release[1]!, undefined));
    await pending;
    const settled = tools(await first.runtime.snapshot());
    expect(settled).toHaveLength(3);
    expect(settled).toMatchObject([
      { state: "success", durationMs: expect.any(Number) },
      { state: "success", durationMs: expect.any(Number) },
      { state: "success", durationMs: expect.any(Number) },
    ]);
    await first.close();
    const reopened = await f.open(control, undefined, location);
    expect(tools(await reopened.runtime.snapshot())).toEqual(settled);
    expect(call).toBe(2);
  },
);

const topicDirectory = (messages: Context["messages"]) =>
  messages.flatMap((message) => {
    if (message.role !== "user") return [];
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return [...text.matchAll(/<project-topic-recall>\n(.+)\n<\/project-topic-recall>/g)].map(
      (match) => JSON.parse(match[1] ?? ""),
    );
  });

const fixtureCakeTurnId = (messages: Context["messages"]) => {
  const id = [...JSON.stringify(messages).matchAll(/<cake-turn id=\\"([0-9a-f-]+)\\"\/>/g)].at(
    -1,
  )?.[1];
  if (!id) throw new Error("Provider did not receive the exact Cake turn ID");
  return id;
};

it("browses attributed and explicitly linked topic originals without requests, index writes or transcript changes", async () => {
  const f = await fixture();
  f.warmCache();
  const sessionId = projectChatSessionId(f.directory);
  const sessionDir = join(f.directory, "project-chat");
  const indexPath = join(sessionDir, "project-topics.sqlite");
  const externalSession = "fixture-native-session";
  const external = {
    sessionId: externalSession,
    role: "assistant" as const,
    timestamp: new Date(1).toISOString(),
  };
  const originals = [
    { ...external, entryId: "z", position: 2, text: "Earlier external decision." },
    { ...external, entryId: "a", position: 9, text: "Later external correction." },
    { ...external, entryId: "missing", position: 5, text: "Deleted text must not leak." },
  ];
  let allowed = true;
  const externalRead = vi.fn(
    async ({ entryId }: { entryId: string }, offset: number, limit: number) => {
      const original = originals.find((item) => item.entryId === entryId && entryId !== "missing");
      if (!original) return;
      const text = original.text.slice(offset, offset + limit);
      return {
        ...original,
        text,
        offset,
        totalChars: original.text.length,
        nextOffset: offset + text.length < original.text.length ? offset + text.length : null,
      };
    },
  );
  const { runtime } = await f.open(undefined, undefined, {
    sessionId,
    sessionDir,
    projectTopicSources: {
      accessible: async (ids) => ids.filter((id) => allowed && id === externalSession),
      read: externalRead,
    },
  });
  const first = `Check the cutover. ${"Keep this exact detail. ".repeat(360).trimEnd()}`;
  async function send(text: string, title?: string) {
    f.answer(() =>
      durableAnswer(
        `<cake-todo>${JSON.stringify({ turnId: fixtureCakeTurnId(f.requests.at(-1)!.messages), todoId: null, ...(title ? { newTopic: true, topicTitle: title } : {}) })}</cake-todo>Reply: ${title ?? text.slice(0, 12)}`,
      ),
    );
    await runtime.prompt(text, "prompt", [], false, crypto.randomUUID());
  }
  await send(first, "Database cutover");
  for (let index = 2; index <= 5; index++) await send(`Follow-up ${index}`);
  await send("Investigate audit retention separately.", "Audit retention");
  const before = await runtime.snapshot();
  const outline = await runtime.inspectSession({ kind: "context-outline" });
  const providerRequests = f.requests.length;
  const firstId = entryOf(before, first);
  const topicId = `topic-${firstId}`;
  const ref = messageReference(sessionId, firstId);
  const browse = async (topicMemory: ProjectTopicBrowseRequest) =>
    decodeProjectTopicBrowse(await runtime.inspectSession({ kind: "topic-memory", topicMemory }));
  expect(await browse({ _tag: "List", state: "active" })).toMatchObject({
    current: { title: "Audit retention" },
    topics: [{ id: topicId, title: "Database cutover" }],
  });
  const history = await browse({ _tag: "History", topicId });
  if (history._tag !== "History" || !history.nextAfter) throw new Error("Expected paged dialogue");
  expect(history.passages.map((item) => item.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
  expect(history.passages[0]).toMatchObject({ ref, text: first.slice(0, 640) });
  expect(await browse({ _tag: "History", topicId, after: history.nextAfter })).toMatchObject({
    passages: [{ text: "Follow-up 5" }, { text: "Reply: Follow-up 5" }],
    nextAfter: null,
  });
  expect(await browse({ _tag: "Original", topicId, ref })).toMatchObject({
    passage: { text: first.slice(0, topicOriginalPageChars), nextOffset: topicOriginalPageChars },
  });
  expect(
    await browse({ _tag: "Original", topicId, ref, offset: topicOriginalPageChars }),
  ).toMatchObject({
    passage: { text: first.slice(topicOriginalPageChars), nextOffset: null },
  });
  const unlinked = messageReference(
    sessionId,
    entryOf(before, "Investigate audit retention separately."),
  );
  expect(await browse({ _tag: "Original", topicId, ref: unlinked })).toEqual({
    _tag: "Original",
    passage: null,
  });
  await expect(readFile(indexPath)).rejects.toMatchObject({ code: "ENOENT" });

  // Seed the same links topic_link owns, in reverse order, including a vanished original.
  const index = openProjectTopicIndex(indexPath, sessionId);
  index.sync(
    [topicId],
    [...originals].reverse().map((original) => ({ topicId, original })),
    0,
  );
  index.close();
  const indexed = await readFile(indexPath);
  const next = await browse({ _tag: "History", topicId, after: history.nextAfter });
  if (next._tag !== "History") throw new Error("Expected linked dialogue");
  expect(next.passages.map((item) => item.text)).toEqual([
    "Follow-up 5",
    "Reply: Follow-up 5",
    "Earlier external decision.",
    "Later external correction.",
  ]);
  const externalRef = messageReference(externalSession, "z");
  expect(await browse({ _tag: "Original", topicId, ref: externalRef })).toMatchObject({
    passage: { text: "Earlier external decision." },
  });
  expect(
    await browse({ _tag: "Original", topicId, ref: messageReference(externalSession, "missing") }),
  ).toMatchObject({ passage: null });
  allowed = false;
  externalRead.mockClear();
  const denied = await browse({ _tag: "History", topicId, after: history.nextAfter });
  if (denied._tag !== "History") throw new Error("Expected scoped dialogue");
  expect(denied.passages.map((item) => item.sessionId)).toEqual([sessionId, sessionId]);
  expect(await browse({ _tag: "Original", topicId, ref: externalRef })).toMatchObject({
    passage: null,
  });
  expect(externalRead).not.toHaveBeenCalled();
  expect(await readFile(indexPath)).toEqual(indexed);
  expect(f.requests).toHaveLength(providerRequests);
  expect((await runtime.snapshot()).parts).toEqual(before.parts);
  expect(await runtime.inspectSession({ kind: "context-outline" })).toEqual(outline);
});

it("keeps the Project Chat topic directory append-only between resets and recalls linked Pi originals after reopen", async () => {
  const f = await fixture();
  f.warmCache();
  const path = join(f.directory, "sessions");
  await mkdir(path, { recursive: true });
  const native = SessionManager.create(
    f.directory,
    cakeWorkspaceSessionDirectory(f.directory, path),
  );
  native.appendMessage({ role: "user", content: "Check the Caldera client adapter", timestamp: 1 });
  const nativeEntry = native.appendMessage(
    durableAnswer("", [
      { type: "thinking", thinking: "HiddenThoughtCobalt" },
      { type: "text", text: "The Caldera client adapter timeout is 41 seconds." },
    ]),
  );
  const externalId = native.getSessionId();
  const externalRef = messageReference(externalId, nativeEntry);
  const deniedId = crypto.randomUUID();
  const read = vi.fn(
    (
      source: { sessionId: string; entryId: string },
      offset: number,
      maxChars: number,
      signal: AbortSignal,
    ) =>
      Effect.runPromise(
        readTopicDialogue(
          { ...source, workingDirectory: f.directory, sessionDirectory: path },
          source.entryId,
          offset,
          maxChars,
        ).pipe(Effect.catch(() => Effect.succeed(undefined))),
        { signal },
      ),
  );
  let externalAccessible = true;
  const summarize = vi.fn(async () => {
    throw new Error("Project Chat never summarizes");
  });
  let limit = 40_000;
  const scope = {
    sessionId: projectChatSessionId(f.directory),
    sessionDir: join(f.directory, "project-chat"),
    projectTopicSources: {
      accessible: async (sessions: readonly string[]) =>
        sessions.filter((id) => id === externalId && externalAccessible),
      read,
    },
    cakeChatMemory: {
      preferences: () => ({ instructions: "", memoryViewBytes: 1_200, contextLimitTokens: limit }),
      summarize,
    },
  };
  let chat = await f.open(undefined, undefined, scope);
  const prefix = (fields: object, text: string) =>
    `<cake-todo>${JSON.stringify({ turnId: "FIXTURE_TURN", todoId: null, ...fields })}</cake-todo>${text}`;
  const providerAnswer = (answer: string) => {
    if (!answer.includes("FIXTURE_TURN")) return durableAnswer(answer);
    return durableAnswer(
      answer.replace("FIXTURE_TURN", fixtureCakeTurnId(f.requests.at(-1)!.messages)),
    );
  };
  const send = async (text: string, answer: string, id = crypto.randomUUID()) => {
    f.answer(() => providerAnswer(answer));
    await chat.runtime.prompt(text, "prompt", [], false, id);
  };
  const call = (name: string, id: string, args: Record<string, string>) => ({
    type: "toolCall" as const,
    name,
    id,
    arguments: args,
  });
  const tools = async (
    text: string,
    calls: readonly ReturnType<typeof call>[],
    finish = "Done",
    id = crypto.randomUUID(),
  ) => {
    const request = f.requests.length + 1;
    f.answer((number) =>
      number === request ? durableAnswer("", [...calls]) : providerAnswer(finish),
    );
    await chat.runtime.prompt(text, "prompt", [], false, id);
    const messages = f.requests.at(-1)?.messages ?? [];
    return Object.fromEntries(
      messages.flatMap((message) =>
        message.role === "toolResult"
          ? [
              [
                message.toolCallId,
                message.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join(""),
              ],
            ]
          : [],
      ),
    );
  };
  const directory = topicDirectory;

  const borealis = `Borealis rollback plan. ${"unrelated background and explanations ".repeat(390).trimEnd()}`;
  const a = crypto.randomUUID();
  await send(
    borealis,
    prefix(
      { newTopic: true, topicTitle: "Borealis rollback" },
      "The Borealis rollback grace window is 17 minutes.",
    ),
    a,
  );
  const discovery = f.requests[0]?.messages.flatMap((message) =>
    message.role === "system" ? (message.toolsAdded ?? []) : [],
  );
  expect(discovery?.map((tool) => tool.name)).toEqual(
    expect.arrayContaining([
      "topics_list",
      "topic_history",
      "topic_sessions",
      "topics_search",
      "topic_link",
      "topic_set_state",
      "archive_search",
      "archive_read",
    ]),
  );
  expect(
    discovery
      ?.map((tool) => tool.name)
      .filter((name) => ["zoom", "date", "memory_repair"].includes(name)),
  ).toEqual([]);
  expect(getSystemMessageText(getCurrentSystemMessage(f.requests[0]!.messages)!)).not.toMatch(
    /\bzoom\b/i,
  );
  const first = await chat.runtime.snapshot();
  const firstId = entryOf(first, borealis);
  const topicA = `topic-${firstId}`;
  const b = crypto.randomUUID();
  await send(
    "Polaris health endpoint",
    prefix(
      { newTopic: true, topicTitle: "Polaris deployment" },
      "The Polaris health endpoint port is 5511.",
    ),
    b,
  );
  expect(directory(f.requests[1]!.messages)).toEqual([
    {
      changes: [{ id: topicA, title: "Borealis rollback", change: "created" }],
      currentTopicId: topicA,
    },
  ]);
  const topicB = `topic-${entryOf(await chat.runtime.snapshot(), "Polaris health endpoint")}`;
  const writes = await tools(
    "Link the exact Caldera result to both topics and mark Borealis resolved",
    [
      call("topic_link", "link-a", { topicId: topicA, ref: externalRef }),
      call("topic_link", "link-b", { topicId: topicB, ref: externalRef }),
      call("topic_link", "deny-link", {
        topicId: topicA,
        ref: messageReference(deniedId, nativeEntry),
      }),
      call("topic_set_state", "resolve", { topicId: topicA, state: "resolved" }),
    ],
  );
  expect(writes["link-a"]).toContain(externalRef);
  expect(writes["link-b"]).toContain(externalRef);
  expect(writes["deny-link"]).toContain("not eligible or accessible");
  expect(writes.resolve).toContain('"state":"resolved"');
  expect(read.mock.calls.every(([source]) => source.sessionId === externalId)).toBe(true);
  const cached = f.requests.at(-1)!.messages;
  await send("Continue the Polaris discussion", "Still on Polaris");
  const warm = f.requests.at(-1)!.messages;
  expect(warm.slice(0, cached.length)).toEqual(cached);
  expect(directory(warm).at(-1)).toEqual({
    changes: [{ id: topicA, title: "Borealis rollback", change: "resolved" }],
  });
  const before = (await chat.runtime.snapshot()).usage?.cakeChatContext;
  if (!before) throw new Error("Missing context accounting");
  limit = before.systemTokens + 7_000;
  expect(limit).toBeLessThan(before.totalTokens);

  const returned = crypto.randomUUID();
  const questions = [
    {
      id: "borealis",
      query: "How long is the Borealis rollback grace window?",
      topicId: topicA,
      answer: "17 minutes",
    },
    {
      id: "polaris",
      query: "What is the Polaris health endpoint port?",
      topicId: topicB,
      answer: "5511",
    },
    {
      id: "cross-session",
      query: "What is the Caldera client adapter timeout?",
      answer: "41 seconds",
    },
    { id: "paraphrase", query: "What was the watchdog waiting period?", answer: "41 seconds" },
  ];
  const atReset = f.requests.length;
  await send(
    "Return to Borealis",
    prefix(
      { newTopic: true, recallTopicId: topicA, topicTitle: "Borealis again" },
      "Recalled the originals.",
    ),
    returned,
  );
  expect((await chat.runtime.snapshot()).usage?.cakeChatContext?.lastSummary?.reason).toBe("limit");
  expect(
    f.requests[atReset]?.messages.some(
      (message) =>
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.startsWith("<chat>\n"),
    ),
  ).toBe(false);
  limit = 40_000;
  await expect(chat.runtime.compact("Generate a summary")).rejects.toThrow(
    "without summarization instructions",
  );
  await chat.runtime.compact();
  const recalled = await tools("Check the recorded details", [
    ...questions.map(({ id, topicId, query }) =>
      call("topics_search", id, topicId ? { query, topicId } : { query }),
    ),
    call("topic_sessions", "sessions", { topicId: topicA }),
    call("topic_history", "exact", { topicId: topicB, ref: externalRef }),
  ]);
  const request = f.requests[atReset]!;
  expect(directory(request.messages)).toEqual([
    expect.objectContaining({
      currentTopicId: topicB,
      active: [{ id: topicB, title: "Polaris deployment" }],
      omittedActive: 0,
      recent: expect.any(Array),
    }),
  ]);
  expect(JSON.stringify(directory(request.messages))).toContain("cake://session/");
  expect(JSON.stringify(directory(request.messages))).not.toContain("HiddenThoughtCobalt");
  expect(recalled.sessions).toContain(externalId);
  expect(recalled.exact).toContain(externalRef);
  expect(recalled.exact).not.toContain("HiddenThoughtCobalt");
  expect(JSON.parse(recalled["cross-session"] ?? "").passages[0]).toMatchObject({
    ref: externalRef,
    topicIds: [topicA, topicB],
  });
  const matches = questions.map(({ id, answer }) =>
    JSON.parse(recalled[id] ?? "").passages.some((passage: { text: string }) =>
      passage.text.includes(answer),
    ),
  );
  expect(matches).toEqual([true, true, true, false]);
  const ranked = JSON.parse(recalled.borealis ?? "").passages;
  expect(ranked[0].text).toContain("17 minutes");
  expect(ranked.length).toBeGreaterThan(1);
  expect(new Set(ranked.map(({ ref }: { ref: string }) => ref)).size).toBe(ranked.length);

  await send(
    "Correction: make it 23 minutes, not 17.",
    prefix({}, "Confirmed: the earlier figure is superseded."),
  );

  const state = await tools("Explicitly reopen Borealis", [
    call("topic_set_state", "reopen", { topicId: topicA, state: "active" }),
  ]);
  expect(state.reopen).toContain('"state":"active"');
  await send("Continue after reopening", "Borealis is active again.");
  expect(directory(f.requests.at(-1)!.messages).at(-1)).toMatchObject({
    changes: [{ id: topicA, change: "reopened" }],
    currentTopicId: topicA,
  });
  await chat.close();
  chat = await f.open(undefined, undefined, scope);
  const replayed = await tools("List topics after a restart", [
    call("topics_list", "list", {}),
    call("topics_search", "shared", { topicId: topicB, query: "Caldera adapter timeout" }),
    call("topics_search", "noncontiguous", { topicId: topicA, query: "Recalled originals" }),
    call("topics_search", "borealis-after-correction", {
      topicId: topicA,
      query: "Borealis rollback grace window",
    }),
    call("topic_history", "ordered", { topicId: topicA, sessionId: scope.sessionId }),
  ]);
  expect(JSON.parse(replayed.list ?? "").topics).toHaveLength(2);
  expect(replayed.shared).toContain(externalRef);
  expect(replayed.noncontiguous).toContain("Recalled the originals.");
  // The old wording still ranks first; history is the evidence of the later correction.
  expect(JSON.parse(replayed["borealis-after-correction"] ?? "").passages[0].text).toContain(
    "17 minutes",
  );
  const ordered = JSON.parse(replayed.ordered ?? "").passages;
  expect(ordered.map(({ role }: { role: string }) => role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
  expect(ordered.at(-2).text).toBe("Correction: make it 23 minutes, not 17.");
  expect(ordered.at(-1).text).toContain("superseded");
  expect(ordered[0].entryId).toBe(firstId);
  expect(ordered[1].text).toContain("17 minutes");
  expect(ordered[2].text).toBe("Return to Borealis");
  externalAccessible = false;
  const hidden = await tools("Check the external link after permissions changed", [
    call("topic_history", "read-denied", { topicId: topicA, ref: externalRef }),
    call("topics_search", "search-denied", { query: "Caldera client adapter timeout" }),
    call("topic_sessions", "sessions-denied", { topicId: topicB }),
  ]);
  expect(hidden["read-denied"]).toContain("not available in this topic");
  expect(hidden["search-denied"]).not.toContain(externalRef);
  expect(hidden["sessions-denied"]).not.toContain(externalId);

  const future = Date.now() + 20 * 60_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(future);
  try {
    await send("Continue the discussion after the cache expires", "Continuing from the directory.");
    expect((await chat.runtime.snapshot()).usage?.cakeChatContext?.lastSummary?.reason).toBe(
      "cache-cold",
    );
    expect(directory(f.requests.at(-1)!.messages)).toEqual([
      expect.objectContaining({
        active: [
          { id: topicA, title: "Borealis rollback" },
          { id: topicB, title: "Polaris deployment" },
        ],
        currentTopicId: topicA,
      }),
    ]);
  } finally {
    clock.mockRestore();
  }

  const fork = await chat.runtime.fork(firstId, "Side chat");
  const side = await f.openSideChat(fork.sessionId);
  const sideRound = f.requests.length + 1;
  f.answer((round) =>
    round === sideRound
      ? durableAnswer("", [call("topics_search", "side-denied", { query: "Caldera" })])
      : durableAnswer("Done"),
  );
  await side.runtime.prompt("Try the parent topic tool", "prompt", []);
  const sideRequest = JSON.stringify(f.requests.at(-1)?.messages);
  expect(sideRequest).toContain("only available in its owning Project Chat");
  expect(sideRequest).not.toContain(externalRef);
  await side.close();

  // Fault injection in the disposable Pi fixture only: a same-ID replacement
  // can no longer be presented as evidence for a stale FTS hit.
  externalAccessible = true;
  const nativeFile = native.getSessionFile();
  if (!nativeFile) throw new Error("Missing native fixture transcript");
  const nativeOriginal = await readFile(nativeFile, "utf8");
  expect(nativeOriginal).toContain("41 seconds");
  await writeFile(nativeFile, nativeOriginal.replace("41 seconds", "23 seconds"));
  const changed = await tools("Check a replaced original", [
    call("topics_search", "changed-search", { topicId: topicB, query: "Caldera timeout 41" }),
    call("topic_history", "changed-exact", { topicId: topicB, ref: externalRef }),
  ]);
  expect(changed["changed-search"]).not.toContain(externalRef);
  expect(changed["changed-exact"]).toContain("23 seconds");
  await rm(nativeFile);
  const missing = await tools("Check a missing original", [
    call("topics_search", "missing-search", { topicId: topicB, query: "Caldera timeout 41" }),
    call("topic_history", "missing-exact", { topicId: topicB, ref: externalRef }),
  ]);
  expect(missing["missing-search"]).not.toContain(externalRef);
  expect(missing["missing-exact"]).toContain("not available in this topic");
  await chat.close();
  chat = await f.open(undefined, undefined, {
    sessionId: projectChatSessionId("/another-project"),
    sessionDir: join(f.directory, "other-chat"),
  });
  const another = await tools("Check another project's directory", [
    call("topics_list", "list-other", {}),
    call("topics_search", "search-other", { query: "Borealis Caldera Polaris" }),
  ]);
  expect(JSON.parse(another["list-other"] ?? "").topics).toEqual([]);
  expect(JSON.parse(another["search-other"] ?? "").passages).toEqual([]);
  await chat.close();
  expect(summarize).not.toHaveBeenCalled();
  const freshStorage = await openNodeSqliteStorage(chat.runtime.sessionFile);
  try {
    expect(
      await freshStorage.findDocument(
        {
          kind: "cake.chat-memory-state",
          scope: {
            kind: "conversation",
            conversationId: ROOT_CONVERSATION_ID,
          },
        },
        "current",
        BACKGROUND_CONTEXT,
      ),
    ).toBeUndefined();
  } finally {
    await freshStorage.close(BACKGROUND_CONTEXT);
  }
});

it("shows all 50 active topics without a lookup and recovers partial coverage across warm turns and restart", async () => {
  const f = await fixture();
  f.warmCache();
  const openEngine = durableChatEngine.openDurableChatEngine;
  const captured = Promise.withResolvers<Awaited<ReturnType<typeof openEngine>>>();
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementationOnce(async (options) => {
    const engine = await openEngine(options);
    captured.resolve(engine);
    return engine;
  });
  let limit = 80_000;
  const scope = {
    sessionId: projectChatSessionId(f.directory),
    sessionDir: join(f.directory, "topic-directory"),
    cakeChatMemory: {
      preferences: () => ({ instructions: "", memoryViewBytes: 1_200, contextLimitTokens: limit }),
      summarize: async () => "Earlier subjects remain accessible in originals.",
    },
  };
  let chat = await f.open(undefined, undefined, scope);
  let { runtime } = chat;
  const titles = Array.from(
    { length: 50 },
    (_, i) => `Topic ${i + 1}: maintenance planning for the validation subsystem`,
  );
  for (const title of titles) {
    f.answer(() => {
      const turnId = fixtureCakeTurnId(f.requests.at(-1)!.messages);
      return durableAnswer(
        `<cake-todo>${JSON.stringify({ turnId, todoId: null, newTopic: true, topicTitle: title })}</cake-todo>Noted.`,
      );
    });
    await runtime.prompt(title, "prompt", []);
  }
  const settled = await runtime.snapshot();
  const topics = titles
    .map((title) => ({ title, id: `topic-${entryOf(settled, title)}` }))
    .reverse();
  const currentTopic = topics[0]!;
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 20 * 60_000);
  try {
    f.answer(() => durableAnswer("Continuing."));
    await runtime.prompt("Continue after the cache expires", "prompt", []);
    const full = f.requests.at(-1)!.messages;
    expect((await runtime.snapshot()).usage?.cakeChatContext?.lastSummary?.reason).toBe(
      "cache-cold",
    );
    expect(full.some((message) => message.role === "toolResult")).toBe(false);
    expect(topicDirectory(full)).toEqual([
      expect.objectContaining({
        active: topics,
        currentTopicId: currentTopic.id,
        omittedActive: 0,
      }),
    ]);

    const toResolve = topics.slice(-16);
    const toolRound = f.requests.length + 1;
    f.answer((round) =>
      round === toolRound
        ? durableAnswer(
            "",
            toResolve.map(({ id }) => ({
              type: "toolCall",
              id: `resolve-${id}`,
              name: "topic_set_state",
              arguments: { topicId: id, state: "resolved" },
            })),
          )
        : durableAnswer("Resolved the requested topics."),
    );
    await runtime.prompt("Resolve the sixteen oldest topics", "prompt", []);
    const beforeDelta = f.requests.at(-1)!.messages;
    f.answer(() => durableAnswer("Continuing."));
    await runtime.prompt("Continue on the current topic", "prompt", []);
    const warm = f.requests.at(-1)!.messages;
    expect(warm.slice(0, beforeDelta.length)).toEqual(beforeDelta);
    expect(topicDirectory(warm)).toEqual([
      ...topicDirectory(full),
      { changes: toResolve.map(({ id, title }) => ({ id, title, change: "resolved" })) },
    ]);

    const status = (await runtime.snapshot()).usage?.cakeChatContext;
    if (!status) throw new Error("Missing accounting for the warm provider request");
    limit = status.systemTokens + 440;
    await runtime.prompt("Continue within a much smaller context", "prompt", []);
    const tight = f.requests.at(-1)!.messages;
    const tightStatus = (await runtime.snapshot()).usage?.cakeChatContext;
    const trim = tightStatus?.lastSummary;
    expect(trim?.reason).toBe("limit");
    const blocks = topicDirectory(tight);
    expect(blocks).toHaveLength(1);
    const overflow = blocks[0];
    expect(overflow.currentTopicId).toBe(currentTopic.id);
    expect(overflow.active[0]).toEqual(currentTopic);
    expect(overflow.active).toEqual(topics.slice(0, overflow.active.length));
    expect(overflow.omittedActive).toBeGreaterThan(0);
    expect(overflow.active.length + overflow.omittedActive).toBe(34);
    expect(overflow).not.toHaveProperty("recent");
    expect(overflow).not.toHaveProperty("changes");
    const encoded = JSON.stringify(overflow);
    const reset = tight.find(
      (message) =>
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes(encoded),
    );
    if (!trim || reset?.role !== "user" || typeof reset.content !== "string")
      throw new Error("Missing tight reset handoff");
    const expanded = reset.content.replace(
      encoded,
      JSON.stringify({
        ...overflow,
        active: topics.slice(0, overflow.active.length + 1),
        omittedActive: overflow.omittedActive - 1,
      }),
    );
    expect(
      trim.afterTokens + estimateTextTokens(expanded) - estimateTextTokens(reset.content),
    ).toBeGreaterThanOrEqual(limit);

    // Older builds persisted the head and full revision but not missing IDs.
    // Reproduce that stored state without changing the head or the warm clock.
    const oldBoundary = defineDoc<{ topicMissing?: string[] }>({
      kind: "cake.chat-run-boundary",
      version: 1,
      scope: "conversation",
      history: "latest",
      fork: "initial",
      checkpointWhen: () => false,
      initial: () => ({}),
    });
    const engine = await captured.promise;
    await engine.root.commit(async (tx) => {
      const boundary = await tx.doc(oldBoundary, engine.root.id);
      expect(boundary.topicMissing).toHaveLength(overflow.omittedActive);
      delete boundary.topicMissing;
    }, BACKGROUND_CONTEXT);

    if (!tightStatus) throw new Error("Missing context accounting after reset");
    limit = tightStatus.totalTokens + 230;
    await runtime.prompt("Continue with a little more room while warm", "prompt", []);
    const partial = f.requests.at(-1)!.messages;
    expect(partial.slice(0, tight.length)).toEqual(tight);
    const firstReveal = topicDirectory(partial).at(-1);
    expect(firstReveal.revealedActive.length).toBeGreaterThan(0);
    expect(firstReveal.omittedActive).toBeGreaterThan(2);
    expect(firstReveal.revealedActive).toEqual(
      topics.slice(overflow.active.length, 34 - firstReveal.omittedActive),
    );

    // The restored runtime still owns the same warm head and its undisplayed IDs.
    await chat.close();
    chat = await f.open(undefined, undefined, scope);
    runtime = chat.runtime;
    const [laterResolved, laterReopened] = topics.slice(32, 34);
    if (!laterResolved || !laterReopened) throw new Error("Expected two omitted targets");
    const lifecycle = [
      [laterResolved.id, "resolved"],
      [laterReopened.id, "resolved"],
      [laterReopened.id, "active"],
    ] as const;
    const lifecycleRound = f.requests.length + 1;
    f.answer((round) =>
      round === lifecycleRound
        ? durableAnswer(
            "",
            lifecycle.map(([id, state], index) => ({
              type: "toolCall",
              id: `late-state-${index}`,
              name: "topic_set_state",
              arguments: { topicId: id, state },
            })),
          )
        : durableAnswer("Updated the requested topics."),
    );
    await runtime.prompt("Resolve two omitted topics and reopen only the second", "prompt", []);
    const beforeRecovery = f.requests.at(-1)!.messages;
    expect(beforeRecovery.slice(0, partial.length)).toEqual(partial);
    const knownBefore = topicDirectory(beforeRecovery).flatMap(
      (block) => block.active ?? block.revealedActive ?? [],
    );
    expect(knownBefore).not.toContainEqual(laterResolved);
    expect(knownBefore).not.toContainEqual(laterReopened);

    limit = 80_000;
    f.answer(() => durableAnswer("Continuing."));
    await runtime.prompt("Continue once context headroom returns while warm", "prompt", []);
    const recovered = f.requests.at(-1)!.messages;
    expect(recovered.slice(0, beforeRecovery.length)).toEqual(beforeRecovery);
    const recovery = topicDirectory(recovered).at(-1);
    expect(recovery).toMatchObject({
      changes: [
        { ...laterResolved, change: "resolved" },
        { ...laterReopened, change: "reopened" },
      ],
      omittedActive: 0,
    });
    const finalActive = [...knownBefore, ...(recovery.revealedActive ?? []), laterReopened];
    expect(finalActive).toHaveLength(33);
    expect(new Set(finalActive.map(({ id }) => id)).size).toBe(33);
    expect(finalActive).toEqual(
      expect.arrayContaining(topics.slice(0, 34).filter(({ id }) => id !== laterResolved.id)),
    );
    await runtime.prompt("Continue again without any topic changes", "prompt", []);
    expect(topicDirectory(f.requests.at(-1)!.messages)).toEqual(topicDirectory(recovered));

    clock.mockReturnValue(now + 40 * 60_000);
    await runtime.prompt("Continue after the next cache expiry", "prompt", []);
    expect(topicDirectory(f.requests.at(-1)!.messages)).toEqual([
      expect.objectContaining({
        active: [currentTopic, laterReopened, ...topics.slice(1, 32)],
        currentTopicId: currentTopic.id,
        omittedActive: 0,
      }),
    ]);
  } finally {
    clock.mockRestore();
  }
});
