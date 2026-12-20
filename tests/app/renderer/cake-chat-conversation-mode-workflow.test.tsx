/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import type { Microphone } from "../../../src/renderer/dictation/microphone";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { projectActivity, projectSnapshot } from "../../../src/services/integrations/projection";
import { createDurableTurnStop } from "../../../src/services/pi-durable/durable-turn-stop";
import { snapshot as runtimeSnapshot } from "../helpers/piRuntimeFixture";
import { partsFromMessage } from "../../../src/services/pi/runtime/message-projection";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import type { SpeechPlayback } from "../../../src/renderer/speech/playback";
import { detectFixtureSpeech } from "../../helpers/speech-detection";
import { speechOutputSettings } from "../../helpers/speech-output";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function cakeChatVoiceFixture(
  options: {
    materialized?: boolean;
    streaming?: boolean;
    project?: boolean;
    drain?: SpeechPlayback["drain"];
  } = {},
) {
  const sessionId = options.project ? projectChatSessionId("/project") : CAKE_CHAT_SESSION_ID;
  let onAudio: ((samples: Float32Array) => void) | undefined;
  const stopCapture = vi.fn();
  const microphone: Microphone = {
    open: vi.fn(async (callback) => {
      onAudio = callback;
      return { stop: stopCapture, finish: async () => {}, discardPending: async () => {} };
    }),
    devices: async () => [],
  };
  const playback: SpeechPlayback = {
    start: vi.fn(async () => {}),
    enqueue: vi.fn(async () => {}),
    drain: vi.fn(options.drain ?? (async () => {})),
    stop: vi.fn(),
  };
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const start = vi.fn<Client["cakeChats"]["start"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000002"),
  );
  const synthesize = vi.fn<Client["speechOutput"]["synthesize"]>(async (_request, consume) =>
    consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" }),
  );
  const fixture = createRendererStoreFixture({
    microphone,
    speechPlayback: playback,
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId: "project-one", projectPath: "/project" })],
    client: {
      dictation: {
        prepare: async () => {},
        release: async () => {},
        transcribe: async () => "What is running right now",
        detectSpeech: detectFixtureSpeech,
      },
      speechOutput: { synthesize, listVoices: async () => [] },
      sessionChats: { prompt, abort: async () => {} },
      cakeChats: { start, setComposing: async () => {} },
    },
  });
  const { root } = fixture;
  root.speechSettingsStore.applySettings({
    ...speechOutputSettings(),
    keyConfigured: true,
    voiceId: "voice",
    modelId: "eleven_flash_v2_5",
    speed: 1,
    voices: [{ id: "voice", name: "Fixture voice" }],
  });
  // The permanent Cake Chat is pending until its first message reaches the backend.
  if (options.materialized === false)
    root.cakeChatCollectionStore.pendingSessions.create(sessionId, "Cake Chat");
  else
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId, title: "Cake Chat" }],
    });
  const chat = root.cakeChatCollectionStore.registry.load(sessionId);
  root.navigationStore.selectCakeChat(sessionId);
  let revision = 0;
  const publish = (parts: UiPart[], streaming = options.streaming ?? false) =>
    act(() => {
      applyConversationUpdate(chat.model, {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: {
          sessionId,
          sessionFile: "/cake-chat.sqlite",
          parts,
          models: [],
          thinkingLevel: "off",
          availableThinkingLevels: ["off"],
          streaming,
          diagnostics: [],
          commands: [],
          compatibility: { resources: [], diagnostics: [] },
          extensionUi: { statuses: [] },
          tree: [],
        },
      });
    });
  publish([
    {
      id: "history",
      renderKey: "history",
      kind: "text",
      role: "assistant",
      text: "Earlier answer that must not be replayed.",
      status: "complete",
    },
  ]);
  const view = render(
    <StoreProvider store={root.dictationStore}>
      <Chat store={chat.conversationSessionStore.chatStore} embedded composerFocusEnabled={false} />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  return {
    root,
    chat,
    prompt,
    start,
    playback,
    synthesize,
    stopCapture,
    user,
    publish,
    async enter() {
      await user.click(screen.getByRole("button", { name: "Enter conversation mode" }));
      await waitFor(() => expect(root.conversationModeStore.phase).toBe("active"));
    },
    async audio(value: number, frames: number) {
      await act(async () => {
        for (let i = 0; i < frames; i++) onAudio?.(new Float32Array(4096).fill(value));
      });
    },
    async say() {
      await act(async () => {
        for (let i = 0; i < 4; i++) onAudio?.(new Float32Array(1600).fill(0.1));
        for (let i = 0; i < 33; i++) onAudio?.(new Float32Array(1600).fill(0));
      });
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("Cake Chat offers the same voice controls and submits speech as an ordinary voice-mode turn", async () => {
  using f = cakeChatVoiceFixture();
  await f.enter();
  expect(f.root.conversationModeStore.sessionId).toBe(CAKE_CHAT_SESSION_ID);
  expect(screen.getByRole("button", { name: "Mute input", pressed: true })).toBeDefined();
  await f.say();
  await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
  expect(f.prompt.mock.calls[0]?.[0]).toMatchObject({
    sessionId: CAKE_CHAT_SESSION_ID,
    text: "What is running right now",
    responseMode: "voice",
  });
  expect(f.start).not.toHaveBeenCalled();
  expect(f.synthesize).not.toHaveBeenCalled();
});

it("Cake Chat speaks only new assistant prose after spoken input, never its history", async () => {
  using f = cakeChatVoiceFixture();
  await f.enter();
  await f.say();
  await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
  f.publish([
    {
      id: "history",
      renderKey: "history",
      kind: "text",
      role: "assistant",
      text: "Earlier answer that must not be replayed.",
      status: "complete",
    },
    {
      id: "input",
      entryId: "input",
      kind: "text",
      role: "user",
      text: "What is running right now",
      status: "complete",
    },
    {
      id: "reply",
      renderKey: "reply",
      kind: "text",
      role: "assistant",
      text: "Two sessions are running. ",
      status: "streaming",
    },
  ]);
  await waitFor(() => expect(f.synthesize).toHaveBeenCalledOnce());
  expect(f.synthesize.mock.calls[0]?.[0]).toEqual({ text: "Two sessions are running." });
});

it("Cake Chat speaks a fast reply first published as its settled original, never older loaded history", async () => {
  using f = cakeChatVoiceFixture();
  await f.enter();
  await f.say();
  await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
  const now = Date.now();
  const reply = (text: string, timestamp: number) => ({
    role: "assistant" as const,
    // Reasoning precedes the prose, so only the reasoning part carries cache `response` data.
    content: [
      { type: "thinking" as const, thinking: "Checking sessions." },
      { type: "text" as const, text },
    ],
    api: "anthropic-messages" as const,
    provider: "anthropic",
    model: "fixture",
    timestamp,
    stopReason: "stop" as const,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  const entry = (id: string, message: { timestamp: number } & Record<string, unknown>) =>
    ({
      type: "message",
      id,
      parentId: null,
      timestamp: new Date(message.timestamp).toISOString(),
      message,
    }) as Parameters<typeof projectSessionEntries>[0][number];
  const input = entry("2", { role: "user", content: "What is running right now", timestamp: now });
  const answer = entry("3", reply("Two sessions are running.", now + 1));
  // Durable publishes whole snapshots; a fast reply may never appear as a live preview.
  f.publish(projectSessionEntries([input, answer]));
  await waitFor(() => expect(f.synthesize).toHaveBeenCalledOnce());
  expect(f.synthesize.mock.calls[0]?.[0]).toEqual({ text: "Two sessions are running." });
  // An older page loaded above the current turn is history requested before entry.
  f.publish(
    projectSessionEntries([entry("1", reply("An older answer.", now - 60_000)), input, answer]),
  );
  await act(async () => {});
  expect(f.synthesize).toHaveBeenCalledOnce();
});

it("typed Cake Chat turns carry voice style only while voice mode is active", async () => {
  using f = cakeChatVoiceFixture();
  await f.enter();
  const input = screen.getByRole("combobox", { name: "Message Cake Chat" });
  await f.user.type(input, "Typed while talking");
  await f.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
  expect(f.prompt.mock.calls[0]?.[0].responseMode).toBe("voice");
  await f.user.click(screen.getByRole("button", { name: "Exit conversation mode" }));
  await f.user.type(input, "Typed after");
  await f.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(2));
  expect(f.prompt.mock.calls[1]?.[0].responseMode).toBe("text");
});

it("Project Chat answers an unrelated turn before slow work returns and speaks one coordinator result only in a gap", async () => {
  let finish!: () => void;
  const draining = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const drain = vi
    .fn(async () => {})
    .mockImplementationOnce(async () => {})
    .mockImplementationOnce(() => draining);
  using f = cakeChatVoiceFixture({ project: true, drain });
  await f.enter();
  const conversation = f.chat.conversationSessionStore.chatStore;
  const submit = async (text: string) =>
    act(async () => {
      expect(await conversation.submit(text)).toBe(true);
    });
  const human = (id: string, text: string): UiPart => ({
    kind: "text",
    id,
    entryId: id,
    role: "user",
    status: "complete",
    text,
  });
  const time = Date.now();
  const reply = (n: number, text: string) =>
    partsFromMessage(
      { role: "assistant", timestamp: time + n, content: [{ type: "text", text }] },
      String(n),
      false,
      String(n),
    );
  const first = "Investigate slow startup";
  await submit(first);
  const parts: UiPart[] = [
    human("1", first),
    ...reply(2, "[[cake:ack]] I'll check startup."),
    {
      kind: "tool",
      id: "launch",
      name: "cake",
      command: "sessions.fork",
      state: "success",
      input: "Startup",
      output: "worker-handle",
    },
    ...reply(3, "[[cake:display]] Startup is running."),
  ];
  f.publish(parts);
  await waitFor(() => expect(drain).toHaveBeenCalledOnce());
  const quick = "What day is it?";
  await submit(quick);
  expect(f.prompt.mock.calls.map(([input]) => input.text)).toEqual([first, quick]);
  parts.push(human("4", quick), ...reply(5, "[[cake:answer]] It's Tuesday.\nFull calendar."));
  f.publish(parts);
  await waitFor(() => expect(drain).toHaveBeenCalledTimes(2));
  const spoken = () => f.synthesize.mock.calls.map(([input]) => input.text);
  expect(spoken()).toEqual(["I'll check startup.", "It's Tuesday."]);
  vi.useFakeTimers();
  parts.push(
    ...reply(6, "Checking a log.").map((p) => ({ ...p, backgroundInputId: "worker-input" })),
    ...reply(9, "Startup waits for indexing. Full diagnostic evidence.").map((p) => ({
      ...p,
      backgroundInputId: "worker-input",
    })),
  );
  f.publish(parts);
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(spoken()).toHaveLength(2);
  await act(async () => finish());
  // Speech begins before the quiet gap. Even after the visible result is
  // replayed in a snapshot it cannot start during input or a foreground turn.
  await f.audio(0.1, 4);
  f.publish(parts, true);
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(spoken()).toHaveLength(2);
  await f.audio(0, 14);
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(spoken()).toHaveLength(2);
  expect(f.prompt).toHaveBeenCalledTimes(3);
  expect(conversation.queuedPrompts).toHaveLength(1);
  parts.push(
    human("7", "What is running right now"),
    ...reply(8, "[[cake:answer]] The review is running."),
  );
  f.publish(parts);
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(spoken()).toEqual([
    "I'll check startup.",
    "It's Tuesday.",
    "The review is running.",
    "Startup waits for indexing.",
  ]);
  f.publish(parts);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(spoken()).toHaveLength(4);
  expect(document.body.textContent).toContain("Full diagnostic evidence.");
  expect(document.body.textContent).not.toContain("[[cake:");
});
it.each(["streamed", "settled"])(
  "seals a previously eligible key reclassified as an untrusted integration result (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const binding = { sessionId: "other", integrationId: "other", nativeRef: "other" };
    const input = {
      kind: "text",
      id: "human",
      role: "user",
      text: "Hello",
      status: "complete",
    } as const;
    const initial = {
      kind: "text",
      id: "reply",
      role: "assistant",
      renderKey: "stable",
      text: "Safe. Pending",
      status: "streaming",
    } as const;
    f.publish(
      [
        ...projectSnapshot(binding, { messages: [], streaming: true, parts: [input, initial] })
          .parts,
      ],
      true,
    );
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(["Safe."]);
    const changed = {
      ...initial,
      voiceLine: "result",
      backgroundInputId: "forged",
      text: "Safe. Private result. ",
    } as const;
    if (schedule === "streamed") {
      const update = projectActivity(
        binding.sessionId,
        { type: "part-updated", part: changed },
        false,
      );
      if (update.type !== "part-updated") throw new Error("Expected part");
      f.publish([input, update.part], true);
    }
    const settled = { ...changed, id: "saved", status: "complete" } as const;
    f.publish([
      ...projectSnapshot(binding, { messages: [], streaming: false, parts: [input, settled] })
        .parts,
    ]);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.body.textContent).toContain("Private result.");
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(["Safe."]);
  },
);
it.each(
  ["streamed", "settled"].flatMap((schedule) =>
    ["same-time", "first-only", "last-only", "different", "missing", "sparse"].map((timing) => ({
      schedule,
      timing,
    })),
  ),
)(
  "keeps raw integration controls and split display details out of synthesis ($schedule, $timing)",
  async ({ schedule, timing }) => {
    using f = cakeChatVoiceFixture();
    await f.enter();
    const human = {
      kind: "text",
      role: "user",
      status: "complete",
      id: "human",
      text: "Hello",
    } as const;
    const binding = { sessionId: "other", integrationId: "other", nativeRef: "other" };
    const marker = "[[cake:display]]";
    const expected: string[] = [];
    const time = Date.now();
    for (let split = 0; split <= marker.length + 1; split++) {
      const first = "Summary " + split + ". ";
      expected.push(first.trim());
      const head = first + marker.slice(0, split);
      const tail = marker.slice(split) + " Private details. More secrets. ";
      const slots = split > marker.length ? [head + tail] : [head, tail];
      const message = (text: string, i: number) =>
        ({
          kind: "text",
          role: "assistant",
          id: split + "-" + i,
          ...(timing === "same-time"
            ? { requestedAt: time + split }
            : {
                ...(timing === "sparse" && i > 0 ? null : { responseToTurnIds: ["shared"] }),
                ...(timing === "different" ||
                ((timing === "first-only" || timing === "sparse") && i === 0) ||
                (timing === "last-only" && i === 1)
                  ? { requestedAt: time + split + i }
                  : null),
              }),
          status: "complete",
          text,
        }) as const;
      if (schedule === "streamed") {
        const update = (text: string, i: number) => {
          const event = projectActivity(
            binding.sessionId,
            { type: "part-updated", part: { ...message(text, i), status: "streaming" } },
            false,
          );
          if (event.type !== "part-updated") throw new Error("Missing integration update");
          return event.part;
        };
        f.publish([human, update(head, 0)], true);
        f.publish([human, ...slots.map(update)], true);
      }
      const settled = projectSnapshot(binding, {
        messages: [],
        streaming: false,
        parts: [
          human,
          ...slots.map(message),
          ...(timing === "same-time"
            ? []
            : [
                {
                  ...message("Next response " + split + ".", 2),
                  responseToTurnIds: ["next"],
                },
              ]),
        ],
      });
      f.publish([...settled.parts]);
      if (timing !== "same-time") expected.push("Next response " + split + ".");
    }
    await waitFor(() => expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected));
    expect(document.body.textContent).toContain("Private details.");
  },
);
it.each(["streamed", "settled"])(
  "does not announce unfinished trusted text when Durable Stop freezes the latest delta (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const projected = (text: string) =>
      partsFromMessage(
        {
          role: "assistant",
          timestamp: time,
          content: [{ type: "text", text: "[[cake:result]] " + text }],
        },
        "live",
        true,
      ).map((part) => ({ ...part, backgroundInputId: "worker" }));
    const time = Date.now();
    const controller = createDurableTurnStop({
      stop: async () => {},
      isDisposed: () => false,
      publish: () => {},
      onEvent: (event) => {
        if (event.type === "snapshot")
          f.publish([...event.snapshot.parts], event.snapshot.streaming);
      },
    });
    const initial = { ...runtimeSnapshot, streaming: true, parts: projected("Checking a log,") };
    controller.project(initial);
    const partial = "Checking a log, the current theory is";
    const delta = projected(partial);
    controller.updateLiveParts(delta, 1);
    if (schedule === "streamed") {
      f.publish(initial.parts, true);
      f.publish(delta, true);
    }
    await controller.abort();
    await controller.waitForStop();
    f.publish([...controller.project(initial).parts]);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(document.body.textContent).toContain(partial);
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual([]);
  },
);
it.each(["streamed", "settled"])(
  "announces the first sentence of the latest trusted original once, never the second slot (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const timestamp = Date.now();
    const project = (live: boolean) =>
      partsFromMessage(
        {
          role: "assistant",
          timestamp,
          content: [
            { type: "text", text: "Startup takes two seconds." },
            { type: "text", text: "Full diagnostic evidence." },
          ],
        },
        live ? "live" : "saved",
        live,
        live ? undefined : "finding",
      ).map((part) => ({ ...part, backgroundInputId: "worker" }));
    if (schedule === "streamed") {
      f.publish(project(true), true);
      await act(async () => vi.advanceTimersByTimeAsync(800));
      expect(f.synthesize).not.toHaveBeenCalled();
    }
    f.publish(project(false));
    await act(async () => vi.advanceTimersByTimeAsync(800));
    f.publish(project(false));
    await act(async () => vi.advanceTimersByTimeAsync(800));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual([
      "Startup takes two seconds.",
    ]);
    expect(document.body.textContent).toContain("Full diagnostic evidence.");
  },
);
it.each(["streamed", "settled"])(
  "prefers a trusted explicit finding over same-original commentary unless the original failed (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const timestamp = Date.now();
    const marker = "[[cake:result]]";
    const project = (live: boolean) => {
      const parts: UiPart[] = [];
      for (const [i, prefix] of ["[[cake:ack]] Checking.", "Checking."].entries()) {
        for (const outcome of ["finding", "failed", "stopped", "silent"]) {
          const origin = i + "-" + outcome;
          const split = i === 0 ? marker.length : 5;
          const message = partsFromMessage(
            {
              role: "assistant",
              timestamp: timestamp + parts.length,
              content: [
                { type: "text", text: prefix },
                { type: "thinking", thinking: "Not a finding." },
                { type: "text", text: marker.slice(0, split) },
                {
                  type: "text",
                  text:
                    marker.slice(split) +
                    " Startup takes " +
                    (i ? "three" : "two") +
                    " seconds.\nPrivate details.",
                },
              ],
            },
            origin,
            live,
            live ? undefined : origin,
          );
          for (const [slot, part] of message.entries()) {
            if (part.kind !== "text") {
              parts.push(part);
              continue;
            }
            parts.push({
              ...part,
              backgroundInputId: origin,
              ...(!live && slot === 0 && outcome === "failed"
                ? { status: "error" as const }
                : null),
              ...(!live && slot > 0 && outcome === "stopped" ? { incompleteResponse: true } : null),
            });
          }
          if (outcome === "silent")
            parts.push({
              kind: "text",
              role: "assistant",
              id: origin + "-silent",
              entryId: origin + "-final",
              requestedAt: timestamp + parts.length,
              backgroundInputId: origin,
              voiceLine: "display",
              status: live ? "streaming" : "complete",
              text: "No announcement.",
            });
        }
      }
      return parts;
    };
    if (schedule === "streamed") {
      f.publish(project(true), true);
      await act(async () => vi.advanceTimersByTimeAsync(800));
      expect(f.synthesize).not.toHaveBeenCalled();
    }
    f.publish(project(false));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    f.publish(project(false));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual([
      "Startup takes two seconds.",
      "Startup takes three seconds.",
    ]);
    expect(document.body.textContent).toContain("Checking.");
    expect(document.body.textContent).toContain("Private details.");
  },
);
it.each(
  ["Pi", "integration"].flatMap((path) =>
    ["streamed", "settled"].flatMap((schedule) =>
      ["adjacent", "reasoning"].map((layout) => ({ path, schedule, layout })),
    ),
  ),
)(
  "cuts speech at ambiguous raw display boundaries across every marker split ($path, $schedule, $layout)",
  async ({ path, schedule, layout }) => {
    using f = cakeChatVoiceFixture();
    await f.enter();
    vi.useFakeTimers();
    const marker = "[[cake:display]]";
    const human = {
      kind: "text",
      role: "user",
      id: "prompt",
      text: "Hello",
      status: "complete",
    } as const;
    const binding = { sessionId: "other", integrationId: "other", nativeRef: "other" };
    const base = Date.now();
    const expected: string[] = [];
    const run = (slots: (string | null)[], spoken = "Public.") => {
      const id = String(expected.length);
      const timestamp = base + expected.length;
      const publish = (count: number, live: boolean) => {
        const blocks = slots.slice(0, count);
        const parts =
          path === "Pi"
            ? partsFromMessage(
                {
                  role: "assistant",
                  timestamp,
                  content: blocks.map((value) => (value === null ? thought : textSlot(value))),
                },
                id,
                live,
                live ? undefined : id,
              )
            : projectSnapshot(binding, {
                messages: [],
                streaming: live,
                parts: blocks.map((value, i) =>
                  value === null
                    ? {
                        kind: "reasoning",
                        id: id + "-reason",
                        text: "Thinking.",
                        status: "complete",
                      }
                    : {
                        kind: "text",
                        role: "assistant",
                        id: id + "-" + i,
                        responseToTurnIds: [id],
                        text: value,
                        status: live ? "streaming" : "complete",
                      },
                ),
              }).parts;
        f.publish([human, ...parts], live);
      };
      if (schedule === "streamed") for (let n = 1; n <= slots.length; n++) publish(n, true);
      publish(slots.length, false);
      expected.push(spoken);
    };
    const prefix = "Public.\n```ts\nline;";
    const tail = " More:\n```\nPrivate details.\n```";
    const before = layout === "adjacent" ? [prefix + "\n```"] : [prefix, null];
    const whitespace = layout === "adjacent" ? "" : "\n  \t";
    run([...before, whitespace + marker + tail]);
    run(["Write `const marker = '[[cake:display]]';` in this file."], "Write in this file.");
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected);
    for (let split = 0; split <= marker.length; split++) {
      if (path === "Pi")
        run(
          [
            "Write `const marker = '" + marker.slice(0, split),
            marker.slice(split) + "';` in this file.",
          ],
          "Write in this file.",
        );
      run([...before, whitespace + marker.slice(0, split), marker.slice(split) + tail]);
      // No closing delimiter, gap or newline: the control still starts a
      // provider slot and must not be treated as embedded code.
      run([prefix, "  " + marker.slice(0, split), marker.slice(split) + tail]);
    }
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected);
    expect(document.body.textContent).toContain("Private details.");
  },
);
const markdownEdges = [
  ["Escape a backtick as \\`.", "Escape a backtick as."],
  ["Escaped \\` then `code` here.", "Escaped then here."],
  ["Checking. `unfinished", "Checking."],
  ["Checking. ``unfinished", "Checking."],
  ["Checking.\n```ts\nSecret code.\n```", "Checking."],
  ["Checking.\n~~~~\nSecret code.\n~~~~", "Checking."],
] as const;
const privacyEdges = [
  ...markdownEdges,
  ["Checking.\n```ts\nUnfinished fence.", "Checking."],
  ["Checking.\n~~~\nUnfinished fence.", "Checking."],
] as const;
const textSlot = (text: string) => ({ type: "text", text });
const thought = { type: "thinking", thinking: "Thinking." };
const markdownGaps = [
  [thought],
  [textSlot("\n")],
  [textSlot("\n"), thought],
  [{ type: "toolCall", id: "tool", name: "read", arguments: {} }, textSlot("\n")],
];

it.each(["streamed", "settled"])(
  "never sends display payloads after escaped, unmatched or fenced Markdown to synthesis (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture();
    await f.enter();
    const human = {
      kind: "text",
      id: "prompt",
      role: "user",
      text: "Hello",
      status: "complete",
    } as const;
    const marker = "[[cake:display]]";
    const expected: string[] = [];
    const base = Date.now();
    for (const [markdown, spoken] of privacyEdges) {
      for (const [index, gap] of markdownGaps.entries()) {
        const timestamp = base + expected.length;
        const split = [0, 1, 5, marker.length - 1][index]!;
        const publish = (tail: string, live: boolean) =>
          f.publish(
            [
              human,
              ...partsFromMessage(
                {
                  role: "assistant",
                  timestamp,
                  content: [
                    textSlot(markdown),
                    ...gap,
                    textSlot(marker.slice(0, split)),
                    textSlot(tail),
                  ],
                },
                "reply",
                live,
                live ? undefined : String(timestamp),
              ),
            ],
            live,
          );
        const tail =
          marker.slice(split) +
          " Example: `Private sentinel.`\n```\nPrivate text.\n~~~\nStill private. ";
        if (schedule === "streamed") {
          publish("", true);
          publish(tail.slice(0, -17), true);
          publish(tail, true);
        }
        publish(tail, false);
        expected.push(spoken);
      }
    }
    await waitFor(() => expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected));
    expect(document.body.textContent).toContain("Private sentinel.");
  },
);
it.each(["streamed", "settled"])(
  "keeps raw integration display text private across malformed formatting (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture();
    await f.enter();
    const binding = { sessionId: "other", integrationId: "other", nativeRef: "other" };
    const expected: string[] = [];
    for (const [markdown, spoken] of privacyEdges) {
      const id = String(expected.length);
      const publish = (tail: string, live: boolean) => {
        const parts = [markdown, "\n", "[[ca", tail].map((text, i) => ({
          kind: "text" as const,
          role: "assistant" as const,
          id: id + "-" + i,
          text,
          responseToTurnIds: [id],
          status: live ? ("streaming" as const) : ("complete" as const),
        }));
        f.publish(
          [
            ...projectSnapshot(binding, {
              messages: [],
              streaming: live,
              parts: [
                { kind: "text", id: "prompt", role: "user", status: "complete", text: "Hello" },
                ...parts,
              ],
            }).parts,
          ],
          live,
        );
      };
      const details =
        "ke:display]] Example: `Private sentinel.`\n```\nPrivate text.\n~~~\nStill private. ";
      if (schedule === "streamed") {
        publish("", true);
        publish(details, true);
      }
      publish(details, false);
      expected.push(spoken);
    }
    await waitFor(() => expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected));
    expect(document.body.textContent).toContain("Private sentinel.");
  },
);
it.each(["streamed", "settled"])(
  "announces the real finding once after plain or acknowledged Markdown (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const marker = "[[cake:result]]";
    const expected: string[] = [];
    const base = Date.now();
    for (const ack of ["", "[[cake:ack]] "]) {
      for (const [markdown] of markdownEdges) {
        const start = expected.length;
        const findings = markdownGaps.map((_, i) => "Finding " + (start + i) + ".");
        const publish = (live: boolean, partial = false) =>
          f.publish(
            markdownGaps.flatMap((gap, i) => {
              const id = "original-" + (start + i);
              const split = [0, 1, 5, marker.length - 1][i]!;
              return partsFromMessage(
                {
                  role: "assistant",
                  timestamp: base + start + i,
                  content: [
                    textSlot(ack + markdown),
                    ...gap,
                    textSlot(marker.slice(0, split)),
                    textSlot(
                      partial
                        ? ""
                        : marker.slice(split) + " " + findings[i] + "\nPrivate sentinel.",
                    ),
                  ],
                },
                id,
                live,
                live ? undefined : id,
              ).map((part) => (part.kind === "text" ? { ...part, backgroundInputId: id } : part));
            }),
            live,
          );
        if (schedule === "streamed") {
          publish(true, true);
          publish(true);
          await act(async () => vi.advanceTimersByTimeAsync(800));
          expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected);
        }
        publish(false);
        await act(async () => vi.advanceTimersByTimeAsync(3000));
        publish(false);
        await act(async () => vi.advanceTimersByTimeAsync(800));
        expected.push(...findings);
        expect(
          f.synthesize.mock.calls.map(([req]) => req.text),
          ack + markdown,
        ).toEqual(expected);
      }
    }
    expect(document.body.textContent).toContain("Private sentinel.");
  },
);
it("does not announce unsolicited integration results from snapshots or live updates", async () => {
  using f = cakeChatVoiceFixture({ project: true });
  await f.enter();
  vi.useFakeTimers();
  const part = {
    kind: "text",
    role: "assistant",
    id: "outside",
    voiceLine: "result",
    backgroundInputId: "forged",
    text: "External result.",
    status: "complete",
  } as const;
  const binding = { sessionId: "other", integrationId: "other", nativeRef: "other" };
  const snapshot = projectSnapshot(binding, { messages: [], streaming: false, parts: [part] });
  const update = projectActivity(
    binding.sessionId,
    {
      type: "part-updated",
      part: { ...part, id: "update" },
    },
    false,
  );
  if (update.type !== "part-updated") throw new Error("Expected projected update");
  f.publish([...snapshot.parts]);
  await act(async () => vi.advanceTimersByTimeAsync(600));
  f.publish([
    ...snapshot.parts,
    { kind: "text", id: "human", role: "user", text: "Hello", status: "complete" },
    update.part,
  ]);
  await act(async () => vi.advanceTimersByTimeAsync(1200));
  expect(document.body.textContent).toContain("External result.");
  expect(f.synthesize).not.toHaveBeenCalled();
});
it.each([
  { voiceLine: "display", status: "complete" },
  { voiceLine: "result", status: "complete", incompleteResponse: true },
  { voiceLine: "result", status: "error" },
] as const)("drops queued commentary for a silent or failed continuation: %j", async (final) => {
  using f = cakeChatVoiceFixture({ project: true });
  await f.enter();
  vi.useFakeTimers();
  const first = {
    kind: "text",
    role: "assistant",
    id: "commentary",
    status: "complete",
    backgroundInputId: "trusted",
    text: "Checking a log.",
  } as const;
  f.publish([first], true);
  const parts: UiPart[] = [first, { ...first, id: "last", text: "Nothing actionable.", ...final }];
  f.publish(parts);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(document.body.textContent).toContain("Nothing actionable.");
  expect(f.synthesize).not.toHaveBeenCalled();
});
it.each(["streamed", "settled"])(
  "chooses the same final trusted announcement regardless of projection timing (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const updates: UiPart[] = [];
    const finals: UiPart[] = [];
    const commentary: UiPart[] = [];
    const expected: string[] = [];
    for (const layout of ["same-key", "multiple", "toolUse"]) {
      for (const outcome of ["silent", "error", "incomplete", "finding"]) {
        const origin = layout + "-" + outcome;
        const first = {
          kind: "text",
          role: "assistant",
          id: origin + "-first",
          renderKey: origin + "-first",
          backgroundInputId: origin,
          text: "Checking a log.",
          status: "complete",
        } as const;
        const last = {
          ...first,
          id: origin + "-last",
          renderKey: layout === "same-key" ? first.renderKey : origin + "-last",
          voiceLine: outcome === "silent" ? "display" : "result",
          status: outcome === "error" ? "error" : "complete",
          incompleteResponse: outcome === "incomplete",
          text:
            outcome === "finding"
              ? "Found " + layout + ".\nPrivate evidence."
              : "Nothing actionable.",
        } as const;
        if (layout === "same-key") commentary.push(first);
        else {
          updates.push({ ...first, status: "streaming" });
          finals.push(layout === "toolUse" ? { ...first, voiceLine: "display" } : first);
        }
        updates.push({ ...first, id: last.id, renderKey: last.renderKey, status: "streaming" });
        finals.push(last);
        if (outcome === "finding") expected.push("Found " + layout + ".");
      }
    }
    // A display detail in the same original does not cancel its spoken result.
    const original = {
      kind: "text",
      role: "assistant",
      id: "finding",
      entryId: "original",
      requestedAt: Date.now(),
      backgroundInputId: "details",
      status: "complete",
      voiceLine: "result",
      text: "Indexing finished.",
    } as const;
    finals.push(original, {
      ...original,
      id: "details",
      voiceLine: "display",
      text: "Private evidence.",
    });
    expected.push(original.text);
    f.publish(commentary, true);
    if (schedule === "streamed") {
      f.publish(updates, true);
      await act(async () => vi.advanceTimersByTimeAsync(800));
    }
    expect(f.synthesize).not.toHaveBeenCalled();
    f.publish(finals);
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    f.publish(finals);
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected);
    expect(document.body.textContent).toContain("Private evidence.");
  },
);
it("rechecks the gap after slow synthesis and reuses the same audio after widget playback", async () => {
  using f = cakeChatVoiceFixture({ project: true });
  await f.enter();
  vi.useFakeTimers();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.synthesize.mockImplementationOnce(async (_request, consume) => {
    await gate;
    await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
  });
  const parts: UiPart[] = [
    {
      kind: "text",
      role: "assistant",
      id: "deferred",
      backgroundInputId: "worker-input",
      text: "Indexing finished.\nDetails.",
      voiceLine: "result",
      status: "complete",
    },
  ];
  f.publish(parts);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(f.synthesize).toHaveBeenCalledOnce();
  act(() => {
    f.root.inlineWidgetStore.speechActive = true;
  });
  await act(async () => {
    release();
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(f.playback.enqueue).not.toHaveBeenCalled();
  act(() => {
    f.root.inlineWidgetStore.speechActive = false;
  });
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(f.playback.enqueue).toHaveBeenCalledOnce();
  expect(f.synthesize).toHaveBeenCalledOnce();
});
it("drops waiting speech on exit without removing the result or reading it on reentry", async () => {
  using f = cakeChatVoiceFixture({ project: true });
  await f.enter();
  const part: UiPart = {
    kind: "text",
    role: "assistant",
    text: "A result.",
    status: "complete",
    requestedAt: Date.now(),
    id: "result",
    backgroundInputId: "worker-input",
    voiceLine: "result",
  };
  f.publish([part], true);
  await act(async () => {
    await f.root.conversationModeStore.exit();
  });
  await f.enter();
  vi.useFakeTimers();
  f.publish([part]);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(f.synthesize).not.toHaveBeenCalled();
  expect(f.chat.model.uiParts).toContainEqual(expect.objectContaining({ text: "A result." }));
});

it("leaving Cake Chat for a Project Session exits voice mode and releases capture", async () => {
  using f = cakeChatVoiceFixture();
  await f.enter();
  act(() => f.root.navigationStore.selectProjectSession("project-one"));
  await waitFor(() => expect(f.root.conversationModeStore.phase).toBe("off"));
  expect(f.stopCapture).toHaveBeenCalled();
});

it("an unmaterialized Cake Chat keeps voice disabled until its first message starts it", () => {
  using f = cakeChatVoiceFixture({ materialized: false });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Enter conversation mode" }).disabled,
  ).toBe(true);
  expect(f.root.conversationModeStore.phase).toBe("off");
});
