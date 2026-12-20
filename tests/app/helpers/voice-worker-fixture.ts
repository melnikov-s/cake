import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry,
  defineExtension,
  defineTool,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";
import { createStore, mount, observable } from "r-state-tree";
import { Type } from "typebox";
import { AgentContextFork } from "../../../src/contracts/cake-chats/agent-context-fork";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { SubagentReportOrigin } from "../../../src/contracts/subagents/subagent-data";
import { subagentCompletionMessage } from "../../../src/contracts/subagents/subagent-report";
import { ConversationModeStore } from "../../../src/renderer/stores/ConversationModeStore";
import { SpeechInputSettingsStore } from "../../../src/renderer/stores/SpeechInputSettingsStore";
import type { CakeSessionRuntime } from "../../../src/services/pi/runtime/cake-session-runtime";
import { openDurableChatEngine } from "../../../src/services/pi-durable/durable-chat-engine";
import { readDurableOriginalPage } from "../../../src/services/pi-durable/durable-chat-history";
import {
  durableInputResponse,
  previousDurableInputModes,
} from "../../../src/services/pi-durable/durable-input-modes";
import { durableInputText } from "../../../src/services/pi-durable/durable-input-presentation";
import { prepareProjectWork } from "../../../src/services/pi-durable/durable-task-attribution";
import { durableAnswer, durableModels } from "../../fixtures/durable-chat";
import { speechOutputSettings } from "../../helpers/speech-output";
import { createTestClient } from "../renderer/test-client";

/** A scripted Durable tool runs the Project Chat launch policy and real fork
 * against a gated worker runtime. Only the model, devices and runtime adapter
 * are fixtures; the resulting report is admitted to the same Durable engine. */
export async function voiceWorkerParent(
  sessionId: string,
  launch: (input: AgentContextFork) => Promise<string>,
) {
  const spoken: string[] = [];
  const client = createTestClient({
    dictation: { prepare: async () => {}, release: async () => {} },
    speechOutput: {
      synthesize: async ({ text }, consume) => {
        spoken.push(text);
        await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
      },
    },
  });
  const window = observable({ sessionId });
  const parts = observable<UiPart[]>([]);
  const preferences = mount(createStore(SpeechInputSettingsStore, {}));
  const voice = mount(
    createStore(ConversationModeStore, {
      preferences,
      speech: client.speechOutput,
      recognition: client.dictation,
      microphone: {
        devices: async () => [],
        open: async () => ({ stop() {}, finish: async () => {}, discardPending: async () => {} }),
      },
      playback: {
        start: async () => {},
        enqueue: async () => {},
        stop() {},
        drain: (signal) =>
          new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
      },
      settings: () => speechOutputSettings({ keyConfigured: true, voiceId: "fixture" }),
      enabled: () => true,
      activeSessionId: () => window.sessionId,
      onError: (message) => assert.fail(message),
      textProcessingMode: () => "raw",
      postProcess: client.workspaces.postProcessDictation,
      deviceId: () => "",
      suspendDictation: async () => {},
      canReleaseRecognition: () => true,
    }),
  );
  const registry = createRegistry();
  const tool = defineTool({
    name: "investigate",
    description: "Investigate startup",
    parameters: Type.Object({}),
    replay: "safe",
    execute: async () => {
      const work = await prepareProjectWork(
        engine.root,
        engine.harness,
        engine.storage,
        () => [],
        "sessions.fork",
      );
      assert.ok(work);
      const input = Schema.decodeUnknownSync(AgentContextFork)(
        work.launchInput({
          name: "Startup",
          initialPrompt: "Check slow startup",
          workspacePath: "/project",
          worktreeName: "startup",
        }),
      );
      const handle = await launch(input);
      return { output: [{ type: "text", text: handle }] };
    },
  });
  registry.install(defineExtension({ name: "local", tools: [tool] }));
  const { models, requests } = durableModels((_request, index) => {
    const answer =
      index === 1
        ? durableAnswer("", [
            { type: "text", text: "[[cake:ack]] I'll check startup." },
            { type: "toolCall", id: "launch", name: "investigate", arguments: {} },
          ])
        : durableAnswer(
            index === 2
              ? "[[cake:display]] Started."
              : index === 3
                ? "[[cake:answer]] It's Tuesday."
                : "[[cake:result]] Indexing delays startup.",
          );
    return { ...answer, timestamp: Date.now() + index };
  });
  const engine = await openDurableChatEngine({
    storage: new MemoryStorage(),
    registry,
    models,
    agent: {
      model: { provider: "fixture", modelId: "fixture" },
      tools: [tool],
      instructions: "Local fixture",
    },
    memory: { budget: () => 4000, summarize: async () => "memory" },
    todos: () => [],
    projectChat: true,
    onReport: (error) => {
      throw error;
    },
    onChanged: () => {},
  });
  const admit = async (text: string, requestId: string, report?: SubagentReportOrigin) => {
    const previous = await previousDurableInputModes(engine.root, [], "follow-up");
    const mode = durableInputResponse(
      previous.response,
      report ? undefined : voice.captureResponseMode(sessionId),
    );
    const content = durableInputText(
      text,
      [],
      false,
      false,
      report,
      mode,
      undefined,
      undefined,
      false,
      report ? undefined : engine.root.id,
    );
    const submission = await engine.root.submit(
      { type: "input", content, requestId, whenBusy: "followUp" },
      BACKGROUND_CONTEXT,
    );
    assert.equal((await submission.wait(BACKGROUND_CONTEXT)).status, "done");
    const page = await readDurableOriginalPage(engine.root);
    parts.splice(0, parts.length, ...page.parts);
  };
  const deliveries: string[] = [];
  const notify: NonNullable<CakeSessionRuntime["notifySubagentCompletion"]> = async (value, id) => {
    assert.ok(id);
    deliveries.push(id);
    await admit(
      subagentCompletionMessage(value),
      id,
      Schema.decodeUnknownSync(SubagentReportOrigin)(value),
    );
  };
  return {
    deliveries,
    requests,
    voice,
    window,
    spoken,
    parts,
    notify,
    enter: () =>
      voice.enter({
        sessionId,
        parts: () => parts,
        canEnter: () => true,
        draft: () => "",
        setDraft() {},
        submitUtterance: async () => false,
      }),
    ask: (text: string) => admit(text, crypto.randomUUID()),
    async close() {
      await voice.exit();
      voice[Symbol.dispose]();
      preferences[Symbol.dispose]();
      await engine.close();
    },
  };
}
