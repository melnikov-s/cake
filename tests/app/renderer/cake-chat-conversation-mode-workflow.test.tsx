/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import type { Microphone } from "../../../src/renderer/dictation/microphone";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { projectActivity, projectSnapshot } from "../../../src/services/integrations/projection";
import { snapshot as runtimeSnapshot } from "../helpers/piRuntimeFixture";
import { partsFromMessage } from "../../../src/services/pi/runtime/message-projection";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import type { SpeechPlayback } from "../../../src/renderer/speech/playback";
import { chosen, speechEndFixture } from "../helpers/speechEnd";
import { detectFixtureSpeech } from "../../helpers/speech-detection";
import { speechOutputSettings } from "../../helpers/speech-output";
import { researchOrigin } from "../../fixtures/subagent-report";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A subagent's report, which starts a background turn. */
const report = (id: string): UiPart => ({
  kind: "text",
  id: `report-${id}`,
  entryId: `report-${id}`,
  role: "user",
  text: "The subagent finished.",
  status: "complete",
  subagentReport: researchOrigin,
});
/** The call that makes the chat show the rest of a background turn. */
const showResult = (id: string): UiPart => ({
  kind: "tool",
  id: `show-${id}`,
  name: "cake",
  command: "messages.show-result",
  input: "{}",
  state: "success",
});
/** Settles background turns one by one, each when the one before it had time to be announced. */
async function publishTurns(publish: (parts: UiPart[]) => void, parts: readonly UiPart[]) {
  const starts = parts.flatMap((part, index) =>
    part.kind === "text" && part.subagentReport ? [index] : [],
  );
  for (const end of [...starts.slice(1), parts.length]) {
    publish(parts.slice(0, end));
    await act(async () => vi.advanceTimersByTimeAsync(800));
  }
}
/** A background turn that shows these parts. */
const shown = (id: string, parts: readonly UiPart[]) => [report(id), showResult(id), ...parts];

function cakeChatVoiceFixture(
  options: {
    materialized?: boolean;
    streaming?: boolean;
    project?: boolean;
    drain?: SpeechPlayback["drain"];
    enqueue?: SpeechPlayback["enqueue"];
    speechEnd?: ReturnType<typeof speechEndFixture>;
    reportVoice?: Client["cakeChats"]["reportVoice"];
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
    enqueue: vi.fn(options.enqueue ?? (async () => {})),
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
        transcribeWords: async () => ({ text: "What is running right now" }),
        detectSpeech: detectFixtureSpeech,
      },
      voiceMode: { hold: () => () => {} },
      speechOutput: { synthesize },
      sessionChats: { prompt, abort: async () => {} },
      cakeChats: {
        start,
        setComposing: async () => {},
        reportVoice: options.reportVoice ?? (async () => {}),
      },
      ...(options.speechEnd ? { workspaces: options.speechEnd.workspaces } : null),
    },
  });
  const { root } = fixture;
  root.speechSettingsStore.applySettings(speechOutputSettings());
  if (options.speechEnd) root.settingsStore.applyApplicationState(1, options.speechEnd.state);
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
      await user.click(screen.getByRole("button", { name: "Enter voice mode" }));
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

it("tells the backend who has the floor in a Project Chat, until voice mode ends", async () => {
  const reportVoice = vi.fn<Client["cakeChats"]["reportVoice"]>(async () => {});
  using f = cakeChatVoiceFixture({ project: true, reportVoice });
  const reports = () => reportVoice.mock.calls.map(([{ report }]) => report);
  await f.enter();
  // Before the microphone is open, so that the chat can get ready.
  expect(reports()[0]).toBe("talking");
  await waitFor(() => expect(reports().at(-1)).toBe("quiet"));
  await f.audio(0.1, 2);
  await waitFor(() => expect(reports().at(-1)).toBe("talking"));
  await f.say();
  await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
  const turnId = TurnId.make("10000000-0000-4000-8000-000000000001");
  const question: UiPart = {
    kind: "text",
    id: "question",
    entryId: "question",
    role: "user",
    turnId,
    text: "What is running right now",
    status: "complete",
  };
  // The answer is due.
  f.publish([question], true);
  await waitFor(() => expect(reports().at(-1)).toBe("talking"));
  const answer: UiPart = {
    kind: "text",
    id: "answer",
    entryId: "answer",
    renderKey: "answer",
    role: "assistant",
    text: "Two sessions are running.",
    status: "complete",
  };
  f.publish([question, answer]);
  await waitFor(() => expect(f.playback.enqueue).toHaveBeenCalled());
  await waitFor(() => expect(reports().at(-1)).toBe("quiet"));
  // A turn that others start leaves the floor to nobody.
  f.publish([question, answer, report("later")], true);
  await act(async () => {});
  expect(reports().at(-1)).toBe("quiet");
  await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
  await waitFor(() => expect(reports().at(-1)).toBe("off"));
  expect(new Set(reportVoice.mock.calls.map(([{ voiceId }]) => voiceId)).size).toBe(1);
});

it("says nothing about voice mode in global Cake Chat, which keeps its own prompt", async () => {
  const reportVoice = vi.fn<Client["cakeChats"]["reportVoice"]>(async () => {});
  using f = cakeChatVoiceFixture({ reportVoice });
  await f.enter();
  await f.say();
  await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
  expect(reportVoice).not.toHaveBeenCalled();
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
  await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
  await f.user.type(input, "Typed after");
  await f.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(2));
  expect(f.prompt.mock.calls[1]?.[0].responseMode).toBe("text");
});

it("Project Chat answers an unrelated turn before slow work returns and does not go back to a result after a newer answer", async () => {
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
    report("startup"),
    ...reply(6, "Checking a log."),
    showResult("startup"),
    ...reply(9, "Startup waits for indexing. Full diagnostic evidence."),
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
  expect(spoken()).toEqual(["I'll check startup.", "It's Tuesday.", "The review is running."]);
  f.publish(parts);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(spoken()).toHaveLength(3);
  await submit("Thanks");
  expect(f.prompt.mock.calls.at(-1)?.[0].responseMode).toMatchObject({
    missed: ["Startup waits for indexing."],
  });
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
  "does not announce unfinished trusted text when Stop ends the latest delta (%s)",
  async (schedule) => {
    using f = cakeChatVoiceFixture({ project: true });
    await f.enter();
    vi.useFakeTimers();
    const time = Date.now();
    const project = (text: string, stopReason?: "aborted") =>
      shown(
        "worker",
        partsFromMessage(
          {
            role: "assistant",
            timestamp: time,
            content: [{ type: "text", text: "[[cake:result]] " + text }],
            ...(stopReason ? { stopReason } : null),
          },
          stopReason ? "saved" : "live",
          !stopReason,
          stopReason && "finding",
        ),
      );
    const partial = "Checking a log, the current theory is";
    if (schedule === "streamed") {
      f.publish(project("Checking a log,"), true);
      f.publish(project(partial), true);
    }
    f.publish(project(partial, "aborted"));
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
      shown(
        "worker",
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
        ),
      );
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
  "prefers a finding over commentary in its message and a silent remark after it, unless it failed (%s)",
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
                    " Startup is " +
                    outcome +
                    (i ? " after commentary" : "") +
                    ".\nPrivate details.",
                },
              ],
            },
            origin,
            live,
            live ? undefined : origin,
          );
          parts.push(report(origin), showResult(origin));
          for (const [slot, part] of message.entries()) {
            if (part.kind !== "text") {
              parts.push(part);
              continue;
            }
            parts.push({
              ...part,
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
    await publishTurns(f.publish, project(false));
    f.publish(project(false));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual([
      "Startup is finding.",
      "Startup is silent.",
      "Startup is finding after commentary.",
      "Startup is silent after commentary.",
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
        const turn = (i: number, live: boolean, partial = false) => {
          const id = "original-" + (start + i);
          const split = [0, 1, 5, marker.length - 1][i]!;
          const message = partsFromMessage(
            {
              role: "assistant",
              timestamp: base + start + i,
              content: [
                textSlot(ack + markdown),
                ...markdownGaps[i]!,
                textSlot(marker.slice(0, split)),
                textSlot(
                  partial ? "" : marker.slice(split) + " " + findings[i] + "\nPrivate sentinel.",
                ),
              ],
            },
            id,
            live,
            live ? undefined : id,
          );
          return shown(id, message);
        };
        const settled: UiPart[] = [];
        for (const [i, finding] of findings.entries()) {
          if (schedule === "streamed") {
            f.publish([...settled, ...turn(i, true, true)], true);
            f.publish([...settled, ...turn(i, true)], true);
            await act(async () => vi.advanceTimersByTimeAsync(800));
            expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected);
          }
          settled.push(...turn(i, false));
          f.publish([...settled]);
          await act(async () => vi.advanceTimersByTimeAsync(800));
          expected.push(finding);
        }
        f.publish([...settled]);
        await act(async () => vi.advanceTimersByTimeAsync(800));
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
    text: "Checking a log.",
  } as const;
  f.publish(shown("worker", [first]), true);
  const parts = shown("worker", [
    first,
    { ...first, id: "last", text: "Nothing actionable.", ...final },
  ]);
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
        const turn = shown(origin, []);
        updates.push(...turn);
        finals.push(...turn);
        if (layout === "same-key") commentary.push(...turn, first);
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
      status: "complete",
      voiceLine: "result",
      text: "Indexing finished.",
    } as const;
    finals.push(...shown("details", []), original, {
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
    await publishTurns(f.publish, finals);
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
  const parts = shown("worker", [
    {
      kind: "text",
      role: "assistant",
      id: "deferred",
      text: "Indexing finished.\nDetails.",
      voiceLine: "result",
      status: "complete",
    },
  ]);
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
    voiceLine: "result",
  };
  f.publish(shown("worker", [part]), true);
  await act(async () => {
    await f.root.conversationModeStore.exit();
  });
  await f.enter();
  vi.useFakeTimers();
  f.publish(shown("worker", [part]));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(f.synthesize).not.toHaveBeenCalled();
  expect(f.chat.model.uiParts).toContainEqual(expect.objectContaining({ text: "A result." }));
});

const question = (id: string, text: string, turnId?: string): UiPart => ({
  kind: "text",
  id,
  entryId: id,
  role: "user",
  status: "complete",
  text,
  ...(turnId ? { turnId } : null),
});
/** One message of the agent, as Pi reports it while it runs and once it is saved. */
const says = (id: string, text: string, live = false) =>
  partsFromMessage(
    { role: "assistant", timestamp: Date.now(), content: [{ type: "text", text }] },
    live ? `live-${id}` : id,
    live,
    live ? undefined : id,
  ).map((part) => ({ ...part, renderKey: id }));
const readFile = (id: string): UiPart => ({
  kind: "tool",
  id,
  name: "read",
  input: "log",
  state: "success",
});
async function talking(
  project: boolean,
  options: Omit<NonNullable<Parameters<typeof cakeChatVoiceFixture>[0]>, "project"> = {},
) {
  const f = cakeChatVoiceFixture({ ...options, project });
  await f.enter();
  await f.say();
  await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
  vi.useFakeTimers();
  return Object.assign(f, {
    spoken: () => f.synthesize.mock.calls.map(([request]) => request.text),
    pass: (ms = 1500) => act(async () => vi.advanceTimersByTimeAsync(ms)),
    /** Which rows the chat shows outside its background work. */
    shownText: () =>
      f.chat.conversationSessionStore.chatStore.conversationParts.flatMap((part) =>
        part.kind === "text" && part.role === "assistant" ? [part.text.trim()] : [],
      ),
  });
}

it.each([
  { chat: "Cake Chat", project: false },
  { chat: "Project Chat", project: true },
])(
  "$chat says nothing of a minimized background turn, and the answers around it once",
  async ({ project }) => {
    using f = await talking(project);
    const before = [
      question("q1", "What is running right now"),
      ...says("lead", "[[cake:ack]] I'll check the sessions."),
      readFile("sessions"),
      ...says("a1", "[[cake:answer]] Two sessions are running."),
    ];
    f.publish(before.slice(0, 3), true);
    await f.pass(100);
    f.publish(before);
    await f.pass();
    const answered = ["I'll check the sessions.", "Two sessions are running."];
    expect(f.spoken()).toEqual(answered);
    vi.mocked(f.playback.stop).mockClear();

    const started = [...before, report("worker")];
    const finding = "[[cake:result]] The worker passed. ";
    // Plain sentences and marked lines, each from its first characters on.
    for (const text of ["I'll ", "I'll read the report. ", "I'll read the report. It is long. "]) {
      f.publish([...started, ...says("b1", text, true)], true);
      await f.pass(100);
    }
    const read = [...started, ...says("b1", "I'll read the report. It is long."), readFile("log")];
    for (const text of ["[[cake:res", finding, `${finding}It is filed.\nDetails.`]) {
      f.publish([...read, ...says("b2", text, true)], true);
      await f.pass(100);
    }
    const quiet = [...read, ...says("b2", `${finding}It is filed.\nDetails.`)];
    f.publish(quiet);
    await f.pass(5000);
    expect(f.spoken()).toEqual(answered);
    expect(f.playback.stop).not.toHaveBeenCalled();
    // The chat keeps the text, in its row of background work.
    expect(f.shownText().join()).not.toContain("report");
    const rows = f.chat.conversationSessionStore.chatStore.backgroundParts;
    expect(rows).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining("It is filed.") }),
    );

    const next = [...quiet, question("q2", "And now?")];
    f.publish([...next, ...says("a2", "One is left. Its tests", true)], true);
    await f.pass(100);
    f.publish([...next, ...says("a2", "One is left. Its tests run.")]);
    await f.pass(5000);
    f.publish([...next, ...says("a2", "One is left. Its tests run.")]);
    await f.pass(5000);
    expect(f.spoken()).toEqual([...answered, "One is left.", "Its tests run."]);
  },
);

it("speaks only what a background turn shows, once and after the turn", async () => {
  using f = await talking(true);
  const start = [
    question("q1", "Why is startup slow?"),
    ...says("a1", "I'll have it checked."),
    report("startup"),
    ...says("b1", "Reading the report."),
  ];
  f.publish(start, true);
  await f.pass();
  const show = showResult("startup");
  const finding = "[[cake:result]] Startup waits for indexing. A cache fixes it.\nEvidence.";
  f.publish([...start, show, ...says("b2", finding, true)], true);
  await f.pass();
  expect(f.spoken()).toEqual(["I'll have it checked."]);
  const settled = [
    ...start,
    show,
    ...says("b2", finding),
    readFile("todo"),
    ...says("b3", "[[cake:display]] Updated the to-do."),
  ];
  f.publish(settled);
  await f.pass(5000);
  f.publish(settled);
  await f.pass(5000);
  expect(f.spoken()).toEqual([
    "I'll have it checked.",
    "Startup waits for indexing. A cache fixes it.",
  ]);
  expect(f.shownText()).toEqual([
    "I'll have it checked.",
    "Startup waits for indexing. A cache fixes it.\nEvidence.",
    "Updated the to-do.",
  ]);
});

it("speaks an answer once the chat shows that it answers the user and not the report before it", async () => {
  using f = await talking(true);
  const start = [
    question("q1", "What is running right now", "turn"),
    ...says("a1", "Let me see."),
    report("worker"),
  ];
  f.publish([...start, ...says("a2", "Two sessions are running. ", true)], true);
  await f.pass();
  expect(f.spoken()).toEqual(["Let me see."]);
  const answer = says("a2", "Two sessions are running.").map((part) => ({
    ...part,
    responseToTurnIds: ["turn"],
  }));
  f.publish([...start, ...answer]);
  await f.pass();
  f.publish([...start, ...answer]);
  await f.pass();
  expect(f.spoken()).toEqual(["Let me see.", "Two sessions are running."]);
});

it("remembers whose turn it is when a long one pushes its own message out of the loaded chat", async () => {
  using f = await talking(true);
  const asked = [question("q1", "What is running right now"), readFile("one")];
  f.publish(asked, true);
  await f.pass(100);
  const late = [readFile("two"), ...says("a1", "Two sessions are running.")];
  f.publish(late);
  await f.pass();
  expect(f.spoken()).toEqual(["Two sessions are running."]);
  f.publish([...late, report("worker"), readFile("three")], true);
  await f.pass(100);
  f.publish([readFile("four"), ...says("b1", "Reading the log. ", true)], true);
  await f.pass(100);
  const quiet = [readFile("four"), ...says("b1", "Reading the log.")];
  f.publish(quiet);
  await f.pass(5000);
  // The next question does not make it an answer.
  f.publish([...quiet, question("q2", "And now?"), ...says("a2", "One is left.")]);
  await f.pass(5000);
  expect(f.spoken()).toEqual(["Two sessions are running.", "One is left."]);
});

it("does not repeat a shown result that the user interrupted, and speaks the next answer", async () => {
  using f = await talking(true);
  let finish = () => {};
  vi.mocked(f.playback.drain).mockImplementation(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  vi.mocked(f.playback.stop).mockImplementation(() => finish());
  const start = [question("q1", "Check it"), ...shown("one", says("b1", "Startup waits."))];
  f.publish(start);
  await f.pass();
  expect(f.spoken()).toEqual(["Startup waits."]);
  act(() => f.root.conversationModeStore.interrupt());
  expect(f.playback.stop).toHaveBeenCalled();
  f.publish(start);
  await f.pass(5000);
  expect(f.spoken()).toEqual(["Startup waits."]);
  f.publish([...start, question("q2", "Why?"), ...says("a2", "It indexes.")]);
  await f.pass();
  expect(f.spoken()).toEqual(["Startup waits.", "It indexes."]);
});

/** Which reply the end-of-speech model gets with the user's words. */
async function judging() {
  let verdict = "finished";
  const model = speechEndFixture(async () => chosen(verdict, verdict === "finished" ? 0.9 : 0.1));
  const f = await talking(true, {
    speechEnd: model,
    // Every buffer is heard to its end at once.
    enqueue: async (_audio, _signal, ended) => ended?.(80, 0),
  });
  verdict = "unfinished";
  return Object.assign(f, {
    /** The user says something and pauses. */
    async replyJudged() {
      const asked = model.provider.mock.calls.length;
      await f.audio(0.1, 4);
      await f.audio(0, 1);
      await f.pass(100);
      expect(model.provider).toHaveBeenCalledTimes(asked + 1);
      return model.provider.mock.calls.at(-1)![0].state.assistant;
    },
  });
}

it("judges the user's words with the reply they heard, not with a newer report that waits to be spoken", async () => {
  using f = await judging();
  const answered = [
    question("q1", "Is the map done?"),
    ...says("a1", "[[cake:answer]] The map is done. Should I add a legend?\nDetails only to read."),
  ];
  f.publish(answered);
  await f.pass();
  expect(f.spoken()).toEqual(["The map is done.", "Should I add a legend?"]);
  // The report arrives while the user talks, so it stays silent for now.
  await f.audio(0.1, 1);
  const reported = [
    ...answered,
    ...shown("storage", says("b1", "[[cake:result]] The storage check passed.")),
  ];
  f.publish(reported);
  expect(await f.replyJudged()).toBe("The map is done. Should I add a legend?");
  expect(f.spoken()).not.toContain("The storage check passed.");
});

it("judges the user's words with a report once it was spoken, and never with a minimized one", async () => {
  using f = await judging();
  const reported = [
    question("q1", "Is the map done?"),
    ...says("a1", "It is done."),
    ...shown("storage", says("b1", "[[cake:result]] The storage check passed. Should I merge it?")),
  ];
  f.publish(reported);
  await f.pass(5000);
  expect(f.spoken().at(-1)).toContain("The storage check passed.");
  f.publish([...reported, report("quiet"), ...says("c1", "Nothing to do here.")]);
  await f.pass(5000);
  expect(await f.replyJudged()).toBe("The storage check passed. Should I merge it?");
});

it("judges the user's words with the last answer in the chat before anything was spoken", async () => {
  using f = await judging();
  f.publish([
    ...says("history", "Which color do you want?"),
    ...shown("storage", says("b1", "Still checking the storage.", true)),
  ]);
  expect(await f.replyJudged()).toBe("Which color do you want?");
});

it("judges the user's words with an answer that the voice could only point to", async () => {
  using f = await judging();
  f.publish([question("q1", "Show me the command"), ...says("a1", "```sh\npnpm test\n```")]);
  await f.pass(5000);
  expect(f.spoken()).toEqual(["The details are in the chat."]);
  expect(await f.replyJudged()).toContain("pnpm test");
});

describe("order of spoken lines", () => {
  const result = (id: string, line: string) =>
    shown(id, says(`r-${id}`, `[[cake:result]] ${line}\nEvidence of ${id}.`));
  async function conversation() {
    const f = await talking(true);
    const answered = [question("q1", "Is it done?"), ...says("a1", "[[cake:answer]] Nearly.")];
    f.publish(answered);
    await f.pass();
    expect(f.spoken()).toEqual(["Nearly."]);
    const { chatStore } = f.chat.conversationSessionStore;
    return Object.assign(f, {
      answered,
      one: result("one", "Search is fixed."),
      two: result("two", "Export needs a decision."),
      since: () => f.spoken().slice(1),
      /** Sends a typed message, and says what the agent learns with it about lines it missed. */
      async send(text: string) {
        await act(async () => {
          expect(await chatStore.submit(text)).toBe(true);
        });
        const mode = f.prompt.mock.calls.at(-1)?.[0].responseMode;
        return typeof mode === "object" ? mode.missed : undefined;
      },
      lastMode: () => f.prompt.mock.calls.at(-1)?.[0].responseMode,
    });
  }

  it("never goes back to two results from before the answer to a message that was held for long", async () => {
    using f = await conversation();
    const { answered, one, two } = f;
    f.prompt.mockClear();
    // He talks for a minute, with pauses, and the first result comes in the middle of it.
    await f.audio(0.1, 4);
    let parts = [...answered, ...one];
    f.publish(parts);
    for (let pause = 0; pause < 6; pause++) {
      await f.audio(0, 2);
      await f.pass(10_000);
      await f.audio(0.1, 4);
    }
    expect(f.since()).toEqual([]);
    await f.audio(0, 14);
    await f.pass(100);
    expect(f.prompt).toHaveBeenCalledOnce();
    // Nothing is lost yet, so the agent hears of nothing.
    expect(f.lastMode()).not.toHaveProperty("missed");
    // His message waits for another background turn, which ends with the second result.
    f.publish([...parts, report("two")], true);
    await f.pass(18_000);
    parts = [...parts, ...two];
    f.publish(parts, true);
    await f.pass(5_000);
    expect(f.since()).toEqual([]);
    parts.push(
      question("q2", "What is running right now"),
      ...says("lead", "[[cake:ack]] I'll look at the log."),
    );
    f.publish(parts, true);
    await f.pass(9_000);
    parts.push(readFile("log"), ...says("a2", "[[cake:display]] Filed it."));
    f.publish(parts);
    await f.pass(200_000);
    expect(f.since()).toEqual(["I'll look at the log."]);
    expect(f.shownText().join()).toContain("Evidence of one.");
    expect(f.shownText().join()).toContain("Evidence of two.");
    // No turn starts for it. His next message carries both, once.
    expect(f.prompt).toHaveBeenCalledOnce();
    expect(await f.send("And now?")).toEqual(["Search is fixed.", "Export needs a decision."]);
    expect(await f.send("Hello?")).toBeUndefined();
  });

  it("skips a lead-in whose answer is ready, and finishes one that plays", async () => {
    using f = await conversation();
    const { answered } = f;
    const asked = (n: number) => question(`q${n}`, `Question ${n}`);
    const lead = (n: number) => says(`lead${n}`, `[[cake:ack]] I'll check ${n}.`);
    const answer = (n: number) => says(`answer${n}`, `[[cake:answer]] It is ${n}.`);
    let parts = [...answered, asked(2), ...lead(2), readFile("2"), ...answer(2)];
    f.publish(parts);
    await f.pass();
    expect(f.since()).toEqual(["It is 2."]);

    // The voice is still making the lead-in when the answer arrives.
    const voice = Promise.withResolvers<void>();
    f.synthesize.mockImplementationOnce(async (_request, consume) => {
      await voice.promise;
      await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
    });
    vi.mocked(f.playback.enqueue).mockClear();
    parts = [...parts, asked(3), ...lead(3)];
    f.publish(parts, true);
    await f.pass();
    parts = [...parts, readFile("3"), ...answer(3)];
    f.publish(parts);
    await f.pass();
    await act(async () => voice.resolve());
    await f.pass();
    expect(f.since()).toEqual(["It is 2.", "I'll check 3.", "It is 3."]);
    expect(f.playback.enqueue).toHaveBeenCalledOnce();

    const playing = Promise.withResolvers<void>();
    vi.mocked(f.playback.drain).mockImplementationOnce(() => playing.promise);
    parts = [...parts, asked(4), ...lead(4)];
    f.publish(parts, true);
    await f.pass();
    vi.mocked(f.playback.stop).mockClear();
    f.publish([...parts, readFile("4"), ...answer(4)]);
    await f.pass();
    await act(async () => playing.resolve());
    await f.pass();
    expect(f.since().slice(3)).toEqual(["I'll check 4.", "It is 4."]);
    expect(f.playback.stop).not.toHaveBeenCalled();
    // A skipped lead-in is no loss.
    expect(await f.send("Thanks")).toBeUndefined();
  });

  it("drops what is left of an older answer once a newer one is ready, and says so", async () => {
    using f = await conversation();
    const { answered } = f;
    const voice = Promise.withResolvers<void>();
    f.synthesize.mockImplementationOnce(async (_request, consume) => {
      await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
      await voice.promise;
    });
    const parts = [
      ...answered,
      question("q2", "Why?"),
      ...says("a2", "It waits. It indexes. It is slow."),
    ];
    f.publish(parts);
    await f.pass();
    f.publish([...parts, question("q3", "Who?"), ...says("a3", "[[cake:answer]] The worker.")]);
    await act(async () => voice.resolve());
    await f.pass();
    expect(f.since()).toEqual(["It waits.", "The worker."]);
    expect(await f.send("Thanks")).toEqual(["It waits."]);
  });

  it("announces two results in a row, but only the newest of two that waited", async () => {
    using f = await conversation();
    const { answered, one, two } = f;
    let parts = [...answered, ...one];
    f.publish(parts);
    await f.pass();
    parts = [...parts, ...two];
    f.publish(parts);
    await f.pass();
    expect(f.since()).toEqual(["Search is fixed.", "Export needs a decision."]);
    expect(await f.send("Good")).toBeUndefined();
    parts.push(question("q2", "Good"), ...says("a2", "[[cake:display]] Filed."));
    f.publish(parts);

    parts = [...parts, ...result("three", "Login is fixed."), ...result("four", "Sync is fixed.")];
    f.publish(parts, true);
    await f.pass(5_000);
    expect(f.since()).toHaveLength(2);
    f.publish(parts);
    await f.pass(5_000);
    expect(f.since().slice(2)).toEqual(["Sync is fixed."]);
    expect(await f.send("Next")).toEqual(["Login is fixed."]);
  });

  it("tells the agent once of a result that the user interrupted", async () => {
    using f = await conversation();
    const { answered, one } = f;
    const playing = Promise.withResolvers<void>();
    vi.mocked(f.playback.drain).mockImplementationOnce(() => playing.promise);
    vi.mocked(f.playback.stop).mockImplementation(() => playing.resolve());
    f.publish([...answered, ...one]);
    await f.pass();
    expect(f.since()).toEqual(["Search is fixed."]);
    act(() => f.root.conversationModeStore.interrupt());
    await f.pass(5_000);
    expect(f.since()).toHaveLength(1);
    expect(await f.send("Wait")).toEqual(["Search is fixed."]);
    expect(f.lastMode()).toMatchObject({
      mode: "voice",
      playback: { status: "interrupted", kind: "result", phrases: 0 },
    });
    expect(await f.send("Go on")).toBeUndefined();
  });

  it("names a result that expired while he talked in the message that he was saying", async () => {
    using f = await conversation();
    const { answered, one } = f;
    f.prompt.mockClear();
    await f.audio(0.1, 4);
    f.publish([...answered, ...one]);
    await f.pass(121_000);
    await f.audio(0, 14);
    await f.pass(100);
    expect(f.prompt).toHaveBeenCalledOnce();
    expect(f.lastMode()).toMatchObject({ mode: "voice", missed: ["Search is fixed."] });
  });

  it("names a result that still waited when voice mode ended in the next typed message", async () => {
    using f = await conversation();
    const { answered, one } = f;
    await f.audio(0.1, 4);
    f.publish([...answered, ...one]);
    await f.pass();
    await act(async () => f.root.conversationModeStore.exit());
    expect(f.since()).toEqual([]);
    expect(await f.send("What came back?")).toEqual(["Search is fixed."]);
    expect(f.lastMode()).toMatchObject({ mode: "text" });
    await f.send("Thanks");
    expect(f.lastMode()).toBe("text");
  });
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
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Enter voice mode" }).disabled).toBe(
    true,
  );
  expect(f.root.conversationModeStore.phase).toBe("off");
});
