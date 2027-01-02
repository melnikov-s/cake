/** @vitest-environment jsdom */
import { createHash } from "node:crypto";
import { Schema } from "effect";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import { applySnapshot, createStore, mount } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArtifactRecord } from "../../../src/contracts/artifacts/artifact-contract";
import { decodeArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Attachment, UiPart } from "../../../src/contracts/conversations/session-contract";
import type { VoiceDevice } from "../../../src/contracts/speech/voice-mode-data";
import { VoiceTraceEvent } from "../../../src/contracts/speech/voice-trace";
import type { TaskInputReference } from "../../../src/contracts/conversations/task-input";
import type { EarlierPicture } from "../../../src/contracts/widgets/widget-view";
import type { Client } from "../../../src/renderer/client/Client";
import { AppNotifications } from "../../../src/renderer/components/app-notifications";
import { ArtifactHost } from "../../../src/renderer/components/artifact-host";
import { ChatConversationControls } from "../../../src/renderer/components/chat-conversation-controls";
import { HiddenWidgetRecordings } from "../../../src/renderer/components/widget-toolbar";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import type { SpeechPlayback } from "../../../src/renderer/speech/playback";
import { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import { boardWidget } from "../../fixtures/board-widget";
import { researchOrigin } from "../../fixtures/subagent-report";
import { installedDictationState } from "../../helpers/dictation";
import { speechOutputSettings } from "../../helpers/speech-output";
import { chosen, speechEndFixture } from "../helpers/speechEnd";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { liveMicrophone } from "./fixtures/live-microphone";
import { runningWidgets } from "./fixtures/running-widgets";
import { createRendererStoreFixture } from "./renderer-store-fixture";

// An HTML widget needs no bundling, and the bundler does not load beside jsdom.
vi.mock("esbuild", () => ({ build: vi.fn() }));

/** The usual pause of voice mode before it sends. */
const PAUSE_MS = 3_000;
const lineageId = decodeArtifactLineageId("board");
const record: ArtifactRecord = {
  artifact: {
    protocol: "cake.artifact/v1",
    id: lineageId,
    sessionId: "author",
    revision: 2,
    title: "Board",
    kind: "widget",
    payload: {
      language: "html",
      source: boardWidget,
      brief: "Board",
      generationSessionId: "private",
      browser: { digest: "c".repeat(64) },
    },
    fallback: { markdown: "Board" },
  },
  workspacePath: "/project",
  digest: "d".repeat(64),
  createdAt: "",
  updatedAt: "",
};

const reference = (name: string, turn: number): TaskInputReference => ({
  kind: "input",
  id: `00000000-0000-4000-8000-${String(turn).padStart(12, "0")}`,
  name,
  mimeType: "image/png",
  byteLength: 4,
});

const onlyMyVoice = { voices: [{ id: "me", name: "My voice" }], selection: ["me"] };

interface BoardApi {
  start(): Promise<unknown>;
  /** The message of a turn waits for this. */
  writing?: Promise<void>;
  /** The pictures of a turn. */
  pictures?(turn: { id: string; earlierImages: readonly EarlierPicture[]; marks: number }): {
    images?: readonly File[];
    userImages?: readonly File[];
    repeatImages?: readonly EarlierPicture[];
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The rules are the same on both. Only the microphone, the voice and what is between them differ. */
const devices = [
  { name: "desktop window", browserHost: false },
  { name: "browser app", browserHost: true },
];

/** The check knows a voice only this much later, and its words show only then. */
const VOICE_KNOWN_MS = 800;
/** Send, Clear and turns work the same with a check of voices, which knows each of them later. */
const checkedDevices = devices.flatMap((device) => [
  { ...device, check: "for everyone", onlyMe: false },
  { ...device, check: "only for the user", onlyMe: true },
]);

async function setup({
  browserHost = false,
  activeSession = "planning",
  speechEnabled = true,
  speechEnd,
  cakeChat = false,
  onlyMe = false,
  interruptions = true,
}: {
  browserHost?: boolean;
  activeSession?: string;
  speechEnabled?: boolean;
  speechEnd?: ReturnType<typeof speechEndFixture>;
  /** Allowed voices: Only my voice. */
  onlyMe?: boolean;
  /** The board belongs to Cake Chat and not to a Project Session. */
  cakeChat?: boolean;
  /** Whether speech interrupts answers. It is off by default, and many of these tests turn it on. */
  interruptions?: boolean;
} = {}) {
  const user = liveMicrophone();
  if (onlyMe) user.voices.library = onlyMyVoice;
  const widgets = runningWidgets(boardWidget);
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make(crypto.randomUUID()),
  );
  /** The voice speaks until the test lets it finish. */
  let spoken = Promise.withResolvers<void>();
  const stopPlayback = vi.fn(() => spoken.resolve());
  const play = vi.fn(async () => {});
  const cue = vi.fn();
  const playback: SpeechPlayback = {
    start: async () => {},
    enqueue: play,
    drain: () => spoken.promise,
    cue,
    stop: stopPlayback,
  };
  const synthesize = vi.fn<Client["speechOutput"]["synthesize"]>(async (_request, consume) =>
    consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" }),
  );
  const trace = vi.fn<Client["speechOutput"]["trace"]>(async () => {});
  const connection = browserHost ? mount(createStore(ConnectionStore, {})) : undefined;
  connection?.connectionChanged(true);
  let over: Parameters<Client["voiceMode"]["hold"]>[1] | undefined;
  const hold = vi.fn<Client["voiceMode"]["hold"]>((_hold, onOver) => {
    over = onOver;
    return () => (over = undefined);
  });
  const fixture = createRendererStoreFixture({
    browserHost,
    connection,
    opusRecorder: user.opusRecorder,
    microphone: user.microphone,
    speechPlayback: playback,
    projects: [projectRecord({ path: "/project" })],
    sessions: ["planning", "release"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project", title: sessionId }),
    ),
    client: {
      voiceMode: { hold },
      ...(browserHost
        ? {
            // Nothing else about speech reaches a browser, so any other call fails.
            voiceMode: {
              ...user.voiceMode,
              hold,
              speak: (text, consume, options) => synthesize({ text }, consume, options),
              trace,
            },
          }
        : { dictation: user.dictation, speechOutput: { synthesize, trace } }),
      inlineWidgets: { open: widgets.open },
      sessionChats: { prompt },
      ...(speechEnd ? { workspaces: speechEnd.workspaces } : null),
      electron: { setFullscreenSurfaceOpen: async () => undefined },
      artifacts: {
        stateRead: async () => ({ lineageId, version: 0, value: null }),
        catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
        reportViewing: async () => undefined,
      },
    },
  });
  const { root } = fixture;
  const applyVoiceState = (allowed: boolean) =>
    root.remoteVoiceStore!.applyState({
      speech: speechOutputSettings(),
      // What the user set in the desktop app.
      settings: {
        enabled: speechEnabled,
        tuning: {},
        interruptions: allowed,
        shortCommands: true,
        textProcessingMode: "raw",
      },
    });
  if (browserHost) applyVoiceState(interruptions);
  else {
    root.speechSettingsStore.applySettings(speechOutputSettings());
    if (interruptions) root.speechInputSettingsStore.setInterruptions(true);
  }
  if (speechEnd) root.settingsStore.applyApplicationState(1, speechEnd.state);
  const chatId = cakeChat ? CAKE_CHAT_SESSION_ID : "planning";
  if (cakeChat)
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId: chatId, title: "Cake Chat" }],
    });
  const session = cakeChat
    ? root.cakeChatCollectionStore.registry.load(chatId)
    : root.sessionRegistry.load(chatId, "/project");
  root.sessionRegistry.load("release", "/project");
  if (cakeChat) root.navigationStore.selectCakeChat(chatId);
  else {
    root.navigationStore.selectProjectSession(activeSession);
    root.projectWorkbenchStore.showLoadedSession(activeSession);
  }
  const parts: UiPart[] = [];
  let revision = 0;
  const publish = (streaming: boolean, part?: UiPart) =>
    act(async () => {
      const at = parts.findIndex(({ id }) => id === part?.id);
      if (part && at < 0) parts.push(part);
      else if (part) parts[at] = part;
      applyConversationUpdate(session.model, {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: {
          sessionId: chatId,
          sessionFile: "/project/session.jsonl",
          parts: [...parts],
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
  await publish(false);
  const view = render(
    <StoreProvider store={root}>
      <StoreProvider store={root.fullscreenSurfaceStore}>
        <ArtifactHost
          record={record}
          presentation="side-panel"
          stateSessionId="author"
          openedFrom={chatId}
          inlineWidgets={root.inlineWidgetStore}
        />
        <AppNotifications />
      </StoreProvider>
    </StoreProvider>,
  );
  const { page } = await widgets.within(view.container);
  const ui = within(view.container);
  await waitFor(() => expect(ui.getByRole("button", { name: "Voice mode" })).toBeTruthy());
  // The real one hashes in a thread, and the fake clock does not wait for that.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_algorithm, data) => {
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    return new Uint8Array(createHash("sha256").update(bytes).digest()).buffer;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  // SAFETY: the test widget publishes these for direct calls from its own code.
  const api = Reflect.get(page, "widget") as BoardApi;
  const pen = (type: string) =>
    act(async () => {
      page.document
        .querySelector("#board")!
        .dispatchEvent(new (Reflect.get(page, "MouseEvent"))(type, { bubbles: true }));
    });
  /** A real click. jsdom's own events never count as one. */
  const press = async (label: string) => {
    const shown = root.widgetViewsStore.views[0]!;
    await act(async () => {
      shown.press(shown.actions.find((action) => action.label === label)!.id, true);
    });
    await user.wait(100);
  };
  return {
    root,
    user,
    hold,
    /** Changes the setting, which the browser app gets from the desktop app. */
    letSpeechInterrupt: (enabled: boolean) =>
      act(async () => {
        if (browserHost) applyVoiceState(enabled);
        else root.speechInputSettingsStore.setInterruptions(enabled);
      }),
    /** Voice mode starts on another device. */
    takeOver: (by: VoiceDevice) => act(async () => over?.({ reason: "started", by })),
    /** The network between the browser and the Mac. */
    connect: (connected: boolean) =>
      act(async () => {
        user.mac.connected = connected;
        connection!.connectionChanged(connected);
        await vi.advanceTimersByTimeAsync(0);
      }),
    api,
    ui,
    press,
    prompt,
    synthesize,
    traced: () => trace.mock.calls.map(([event]) => event),
    play,
    cue,
    stopPlayback,
    pen: { down: () => pen("pointerdown"), up: () => pen("pointerup") },
    /** Draws one short stroke. */
    async stroke() {
      await pen("pointerdown");
      await user.wait(200);
      await pen("pointerup");
    },
    composer: session.conversationSessionStore.composerStore.draftStore,
    /** What the widget knows: voice mode in this chat, phase, sent turns and answered turns. */
    seen: () => page.document.querySelector("#shown")!.textContent,
    /** The sign in the top row that words wait for the agent. */
    held: () =>
      within(ui.getByRole("group", { name: "Voice mode in Board" })).queryByText(
        "Not sent yet, waits for the agent",
      ) !== null,
    status: () =>
      ui.queryByRole("group", { name: "Voice mode in Board" })?.querySelector("[data-activity]")
        ?.textContent,
    sent: () => prompt.mock.calls.map(([message]) => message.text.split("-->\n\n").at(-1)),
    publish,
    spoken: () => synthesize.mock.calls.map(([request]) => request.text),
    /** The agent takes the last message and answers it, still at work. */
    async answer(text: string, turn: number) {
      const message = prompt.mock.calls[turn - 1]![0];
      const stored = (picture: (typeof message.attachments)[number]) =>
        picture.kind === "input" ? picture : reference("name" in picture ? picture.name : "", turn);
      await publish(true, {
        id: `user-${turn}`,
        entryId: `user-${turn}`,
        kind: "text",
        role: "user",
        text: message.text,
        status: "complete",
        turnId: message.clientId,
        ...(message.widgetMessage
          ? {
              widgetMessage: {
                widget: message.widgetMessage.widget,
                sessionId: "planning",
                pictures: [
                  ...message.attachments.map(stored),
                  ...message.widgetMessage.userImages.map((picture) => ({
                    ...stored(picture),
                    userOnly: true as const,
                  })),
                ].map(({ userOnly, ...item }: TaskInputReference & { userOnly?: true }) => ({
                  name: item.name,
                  reference: item,
                  ...(userOnly ? { userOnly } : null),
                })),
              },
            }
          : null),
      });
      await publish(true, {
        id: `answer-${turn}`,
        renderKey: `answer-${turn}`,
        kind: "text",
        role: "assistant",
        text,
        status: "complete",
      });
    },
    /** The agent has nothing more to do. */
    done: (turn: number) =>
      publish(
        false,
        parts.find(({ id }) => id === `answer-${turn}`),
      ),
    async finishSpeaking() {
      await act(async () => spoken.resolve());
      spoken = Promise.withResolvers<void>();
    },
    close: () => act(() => view.unmount()),
    [Symbol.dispose]() {
      cleanup();
      widgets.close();
      vi.useRealTimers();
      fixture[Symbol.dispose]();
      connection?.[Symbol.dispose]();
    },
  };
}

describe.each(devices)("voice mode on a board in the $name", (host) => {
  it("sends words with the marks between them once the user is quiet and the pen is up", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    expect(test.status()).toBe("Listening");

    // Drawing alone says nothing yet.
    await test.stroke();
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();

    await test.user.say("move this");
    await test.stroke();
    await test.user.say("over there");
    await test.user.wait(PAUSE_MS - 500);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.wait(1_000);
    expect(test.sent()).toEqual(["move[^1] this over[^2] there"]);
    expect(test.prompt.mock.calls[0]![0]).toMatchObject({
      sessionId: "planning",
      responseMode: "voice",
      widgetMessage: { widget: { lineageId: "board" } },
    });
    // The words are in the chat, not in its composer.
    expect(test.composer.text).toBe("");
    // The log says where they went, but not what they were.
    const heard = test.traced().filter(({ step }) => step === "heard");
    expect(heard.length).toBeGreaterThan(0);
    for (const event of heard)
      expect(event).toMatchObject({ outcome: "to-widget", recognized: true });
    expect(JSON.stringify(test.traced())).not.toMatch(/move|there/);

    await test.answer("Moved.", 1);
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(1_000);
    await test.user.say("and rename it");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()[1]).toBe("and rename it");
  });

  it("sends an unchanged board again by name, and a changed or marked one as a new picture", async () => {
    using test = await setup(host);
    const offered: (readonly EarlierPicture[])[] = [];
    let board = "first";
    const drawn = new Map<string, string>();
    const png = (name: string) =>
      new File([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], name, { type: "image/png" });
    // What the drawing template does: it draws only what no earlier picture shows.
    test.api.pictures = ({ id, earlierImages, marks }) => {
      offered.push(earlierImages);
      const same = !marks && earlierImages.find(({ turn }) => drawn.get(turn) === board);
      if (same) return { repeatImages: [same] };
      if (!marks) drawn.set(id, board);
      return {
        images: [png("board.png")],
        userImages: marks ? [png("mark-1.png")] : [],
      };
    };
    const turn = async (words: string, number: number, stroke = false) => {
      if (stroke) await test.stroke();
      await test.user.say(words);
      await test.user.wait(PAUSE_MS + 500);
      const { attachments, widgetMessage } = test.prompt.mock.calls[number - 1]![0];
      await test.answer("Yes.", number);
      await test.finishSpeaking();
      await test.done(number);
      await test.user.wait(1_000);
      return [...attachments.map(({ kind }) => kind), widgetMessage?.userImages.length];
    };
    await test.press("Voice mode");
    expect(await turn("what is this", 1)).toEqual(["image", 0]);
    expect(await turn("and that", 2)).toEqual(["input", 0]);
    expect(test.prompt.mock.calls[1]![0].attachments).toEqual([reference("board.png", 1)]);
    expect(await turn("look here", 3, true)).toEqual(["image", 1]);
    expect(test.sent()[2]).toBe("look[^1] here");
    expect(await turn("fine", 4)).toEqual(["input", 0]);
    board = "changed";
    expect(await turn("and now", 5)).toEqual(["image", 0]);
    // Each turn is offered what the agent got, never what only the user got.
    expect(offered.map((list) => list.map(({ name }) => name))).toEqual([
      [],
      ["board.png"],
      ["board.png", "board.png"],
      ["board.png", "board.png", "board.png"],
      ["board.png", "board.png", "board.png", "board.png"],
    ]);

    // The log can tell where the time went, and nothing else.
    const turns = test.traced().filter((event) => event.step === "turn");
    expect(turns.map(({ pictures, repeatedPictures }) => [pictures, repeatedPictures])).toEqual([
      [1, 0],
      [0, 1],
      [2, 0],
      [0, 1],
    ]);
    const { recognizedMs, endedMs, writtenMs, dispatchedMs, acceptedMs, turn: id } = turns[0]!;
    expect(id).toBe(test.prompt.mock.calls[0]![0].clientId);
    const times = [recognizedMs, endedMs, writtenMs, dispatchedMs, acceptedMs];
    expect(times).toEqual(times.toSorted((left, right) => left! - right!));
    expect(endedMs).toBeGreaterThan(PAUSE_MS - 600);
    expect(turns[0]).toMatchObject({
      firstTextMs: expect.any(Number),
      synthesisMs: expect.any(Number),
      audioMs: expect.any(Number),
    });
    expect(JSON.stringify(turns)).not.toMatch(/what is|board|png/);
  });

  it("refuses a picture that the chat never got from this conversation", async () => {
    using test = await setup(host);
    test.api.pictures = () => ({ repeatImages: [{ turn: "live-other-1", name: "board.png" }] });
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.prompt).not.toHaveBeenCalled();
    expect(test.composer.text).toBe("what is this");
  });

  it("sends what is drawn after the last word with this turn and again with the next", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("move");
    await test.stroke();
    await test.user.say("this");
    await test.user.wait(PAUSE_MS - 1_000);
    await test.pen.down();
    await test.user.wait(1_500);
    // The pause is over, but the pen is down.
    expect(test.prompt).not.toHaveBeenCalled();
    await test.pen.up();
    // The head of an arrow could still follow its line.
    await test.user.wait(500);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.wait(1_000);
    expect(test.sent()).toEqual(["move this[^1] [^2 later]"]);

    // The same mark, now from before the last word. Then it is done.
    await test.user.say("over there");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()[1]).toBe("over[^2] there");
    await test.user.say("thanks");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()[2]).toBe("thanks");
  });

  it("does not wait for a long drawing that begins right after the last word", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.pen.down();
    await test.user.wait(PAUSE_MS + 1_500);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.wait(1_000);
    expect(test.sent()).toEqual(["what is this"]);

    // The pen is still down. The stroke goes on through the answer, and only the next turn has it.
    await test.answer("That is the queue.", 1);
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(2_000);
    await test.pen.up();
    await test.user.say("and this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()[1]).toBe("and[^1] this");
  });

  it("waits two seconds at most, however many strokes follow each other", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("look");
    await test.user.wait(PAUSE_MS - 500);
    for (let stroke = 0; stroke < 4; stroke++) {
      expect(test.prompt).not.toHaveBeenCalled();
      await test.stroke();
      await test.user.wait(400);
    }
    await test.user.wait(400);
    expect(test.sent()).toEqual(["look [^1 later] [^2 later] [^3 later] [^4 later]"]);
  });

  it("makes one turn of speech that goes on before the send", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("remove");
    await test.pen.down();
    await test.user.wait(PAUSE_MS + 1_000);
    await test.user.say("both of them");
    await test.pen.up();
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["remove both[^1] of them"]);
  });

  it("keeps what is said and drawn during an answer for the next turn, and an interruption stops the voice", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    // The local voice loads while the user speaks, and nobody hears it.
    expect(test.synthesize).toHaveBeenCalledOnce();
    expect(test.play).not.toHaveBeenCalled();
    test.synthesize.mockClear();
    await test.user.say("what is this");
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    await act(async () => writing.resolve());
    await test.user.wait(100);
    expect(test.status()).toBe("Thinking");
    expect(test.seen()).toBe("on thinking 1 0");

    await test.answer("That is the public API.", 1);
    expect(test.synthesize.mock.calls.map(([request]) => request.text)).toEqual([
      "That is the public API.",
    ]);
    expect(test.status()).toBe("Answering");
    await test.stroke();
    // A short word is no interruption and no turn.
    await test.user.say("okay");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Answering");
    expect(test.prompt).toHaveBeenCalledOnce();

    test.stopPlayback.mockClear();
    await test.user.say("no I mean this one here");
    await test.user.wait(500);
    expect(test.stopPlayback).toHaveBeenCalled();
    expect(test.status()).toBe("Listening");
    await test.user.wait(PAUSE_MS);
    expect(test.sent()[1]).toBe("no[^1] I mean this one here");
    expect(test.prompt.mock.calls[1]![0].responseMode).toMatchObject({
      mode: "voice",
      playback: { status: "interrupted" },
    });

    await test.answer("Ah, the queue.", 2);
    await test.finishSpeaking();
    await test.done(2);
    await test.user.wait(1_000);
    expect(test.seen()).toBe("on listening 2 2");
  });

  it("only silences an answer with Stop answer, which shows only if speech can't", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public API.", 1);
    expect(test.ui.queryByRole("button", { name: "Stop answer" })).toBeNull();
    await test.letSpeechInterrupt(false);
    test.stopPlayback.mockClear();
    await act(async () => test.ui.getByRole("button", { name: "Stop answer" }).click());
    expect(test.stopPlayback).toHaveBeenCalled();
    expect(test.status()).not.toBe("Answering");
    expect(test.ui.queryByRole("button", { name: "Stop answer" })).toBeNull();
    await test.done(1);
    await test.user.say("show me the other one");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent().slice(1)).toEqual(["show me the other one"]);
  });

  it("follows the setting while an answer plays", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public API.", 1);
    test.stopPlayback.mockClear();
    // Not enough words yet, and the rest comes after the change.
    await test.user.say("no I");
    await test.letSpeechInterrupt(false);
    await test.user.say("mean the other box");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(test.prompt).toHaveBeenCalledOnce();
    expect(test.held()).toBe(true);

    await test.letSpeechInterrupt(true);
    expect(test.held()).toBe(false);
    await test.user.say("go back to the first one");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.stopPlayback).toHaveBeenCalled();
    expect(test.sent().slice(1)).toEqual(["no I mean the other box go back to the first one"]);
  });

  it("says nothing of background work that the chat keeps minimized, and shown results once", async () => {
    using test = await setup({ ...host, cakeChat: true });
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("It is a queue.", 1);
    await test.done(1);
    await test.finishSpeaking();
    await test.user.wait(1_000);
    // The first one only loads the voice.
    const answered = ["Ready.", "It is a queue."];
    expect(test.spoken()).toEqual(answered);

    const input = { kind: "text", role: "user", text: "Done.", status: "complete" } as const;
    const reply = { kind: "text", role: "assistant" } as const;
    const report = { ...input, subagentReport: researchOrigin };
    await test.publish(true, { ...report, id: "report-1" });
    const reading = { ...reply, id: "quiet", renderKey: "quiet" };
    await test.publish(true, { ...reading, text: "I read the report. ", status: "streaming" });
    await test.user.wait(500);
    await test.publish(false, { ...reading, text: "I read the report. ", status: "complete" });
    await test.user.wait(5_000);
    expect(test.spoken()).toEqual(answered);

    await test.publish(true, { ...report, id: "report-2" });
    await test.publish(true, {
      kind: "tool",
      id: "show",
      name: "cake",
      command: "messages.show-result",
      input: "{}",
      state: "success",
    });
    const result = { ...reply, id: "result", renderKey: "result", voiceLine: "result" } as const;
    await test.publish(true, { ...result, text: "The queue is full.", status: "streaming" });
    await test.user.wait(1_000);
    expect(test.spoken()).toEqual(answered);
    await test.publish(false, { ...result, text: "The queue is full.", status: "complete" });
    await test.user.wait(1_000);
    await test.finishSpeaking();
    await test.user.wait(5_000);
    expect(test.spoken()).toEqual([...answered, "The queue is full."]);
  });

  it("does not speak a result while a turn goes out or waits for its answer, nor after the answer", async () => {
    using test = await setup({ ...host, cakeChat: true });
    await test.press("Voice mode");
    const input = { kind: "text", role: "user", text: "Done.", status: "complete" } as const;
    const result = async (id: string, text: string) => {
      await test.publish(false, { ...input, id: `report-${id}`, subagentReport: researchOrigin });
      await test.publish(false, {
        kind: "tool",
        id: `show-${id}`,
        name: "cake",
        command: "messages.show-result",
        input: "{}",
        state: "success",
      });
      await test.publish(false, {
        kind: "text",
        role: "assistant",
        id,
        renderKey: id,
        voiceLine: "result",
        text,
        status: "complete",
      });
    };
    const delivery = Promise.withResolvers<void>();
    test.prompt.mockImplementationOnce(async () => {
      await delivery.promise;
      return TurnId.make(crypto.randomUUID());
    });
    await test.user.say("what is this");
    await result("early", "The queue is full.");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.prompt).toHaveBeenCalledOnce();
    await test.user.wait(3_000);
    await act(async () => delivery.resolve());
    await test.user.wait(3_000);
    expect(test.spoken()).toEqual(["Ready."]);

    await test.answer("It is a queue.", 1);
    await test.done(1);
    await test.finishSpeaking();
    await test.user.wait(5_000);
    expect(test.spoken()).toEqual(["Ready.", "It is a queue."]);

    await test.user.say("and what is that");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.prompt.mock.calls[1]![0].responseMode).toMatchObject({
      missed: ["The queue is full."],
    });
  });

  it("counts a turn as answered only when the agent is done and its voice is silent", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("draw a queue");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("I add it.", 1);
    await test.done(1);
    await test.user.wait(2_000);
    expect(test.seen()).toBe("on answering 1 0");
    await test.finishSpeaking();
    await test.user.wait(1_000);
    expect(test.seen()).toBe("on listening 1 1");
  });

  it("ends with one click, and leaves unsent words in the composer", async () => {
    using test = await setup(host);
    await expect(test.api.start()).rejects.toThrow("only right after the user clicks");
    await test.press("Voice mode");
    test.composer.setText("Typed before.");
    await test.user.say("not finished yet");
    await test.user.wait(1_000);
    await act(async () => test.ui.getByRole("button", { name: "End voice mode" }).click());
    await test.user.wait(PAUSE_MS + 500);
    expect(test.user.listening).toBe(false);
    expect(test.prompt).not.toHaveBeenCalled();
    expect(test.composer.text).toBe("Typed before. not finished yet");
    expect(test.status()).toBeUndefined();
    expect(test.seen()).toBe("off idle 0 0");
    expect(test.ui.getByRole("button", { name: "Voice mode" })).toBeTruthy();
  });

  it("gives the words back if the chat does not take the turn", async () => {
    using test = await setup(host);
    test.prompt.mockRejectedValueOnce(new Error("Connection lost"));
    await test.press("Voice mode");
    await test.user.say("add a queue");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.user.listening).toBe(false);
    expect(test.composer.text).toBe("add a queue");
    expect(test.seen()).toBe("off idle 0 0");
  });

  it.each(["writes", "sends"])(
    "gives the words back if the user ends voice mode while the board %s the turn",
    async (step) => {
      using test = await setup(host);
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      if (step === "writes") test.api.writing = promise;
      else test.prompt.mockImplementationOnce(() => promise.then(() => TurnId.make("never")));
      await test.press("Voice mode");
      await test.user.say("add a queue");
      await test.user.wait(PAUSE_MS + 500);
      expect(test.status()).toBe("Sending");
      await act(async () => test.ui.getByRole("button", { name: "End voice mode" }).click());
      await act(async () => (step === "writes" ? resolve() : reject(new Error("Connection lost"))));
      await test.user.wait(500);
      expect(test.prompt).toHaveBeenCalledTimes(step === "writes" ? 0 : 1);
      expect(test.composer.text).toBe("add a queue");
    },
  );

  it("joins voice mode that is already on, and leaves it on when the board closes", async () => {
    using test = await setup(host);
    const { root, user } = test;
    const { conversationModeStore: voice } = root;
    await act(() => voice.enter(root.sessionRegistry.findSession("planning")!.conversationTarget));
    expect(test.seen()).toBe("on idle 0 0");
    expect(test.status()).toBeUndefined();
    test.stopPlayback.mockClear();

    // What he says while he clicks began in the chat, and is sent from there.
    await user.say("first the");
    await test.press("Voice mode");
    await user.say("chat");
    await user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Listening");
    expect(user.opened).toBe(1);
    expect(test.sent()).toEqual(["first the chat"]);
    expect(test.prompt.mock.calls[0]![0].widgetMessage).toBeUndefined();

    await user.say("now this");
    await test.stroke();
    await user.wait(PAUSE_MS + 500);
    expect(test.sent()[1]).toBe("now this [^1 later]");

    await user.say("and in");
    test.close();
    await user.wait(100);
    expect(voice).toMatchObject({ phase: "active", turns: undefined });
    expect(test.composer.text).toBe("and in");
    await user.say("the chat again");
    await user.wait(PAUSE_MS + 500);
    expect(test.sent()[2]).toBe("and in the chat again");
    expect(user.opened).toBe(1);
    expect(test.stopPlayback).not.toHaveBeenCalled();
  });

  it("ends with voice mode when a recording or another chat ends that", async () => {
    using test = await setup(host);
    const { root } = test;
    await test.press("Voice mode");
    await act(async () => root.widgetViewsStore.props.silence());
    expect(test.status()).toBeUndefined();
    expect(document.body.textContent).toContain("Board no longer listens");

    await test.press("Voice mode");
    await act(async () => {
      root.navigationStore.selectProjectSession("release");
      root.projectWorkbenchStore.showLoadedSession("release");
    });
    await test.user.wait(100);
    expect(test.user.listening).toBe(false);
    expect(test.status()).toBeUndefined();
  });
});

it.each([
  [
    { browserHost: true, speechEnabled: false },
    "Turn on Settings → Voice & Dictation → Enable speech in the Cake app first.",
  ],
  [{ activeSession: "release" }, "Open this from the chat that you want to talk to."],
  [
    { browserHost: true, activeSession: "release" },
    "Open this from the chat that you want to talk to.",
  ],
])("says why it can't start (%o)", async (options, reason) => {
  using test = await setup(options);
  await test.press("Voice mode");
  expect(document.body.textContent).toContain(reason);
  expect(test.user.listening).toBe(false);
});

describe.each(checkedDevices)("taking turns on a board in the $name, $check", (host) => {
  const known = host.onlyMe ? VOICE_KNOWN_MS : 0;
  const click = async (test: Awaited<ReturnType<typeof setup>>, name: string) => {
    await act(async () => test.ui.getByRole("button", { name }).click());
    await act(async () => vi.advanceTimersByTimeAsync(0));
  };
  /** The agent works on the first question. */
  async function working(options: Parameters<typeof setup>[0] = {}) {
    const test = await setup({ ...host, interruptions: false, ...options });
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["what is this"]);
    expect(test.status()).toBe("Thinking");
    expect(test.held()).toBe(false);
    await test.publish(true);
    test.stopPlayback.mockClear();
    return test;
  }

  it("keeps words and marks while it works and speaks, and sends them with what follows", async () => {
    using test = await working();
    await test.user.say("move that");
    await test.stroke();
    await test.user.wait(PAUSE_MS * 2);
    expect(test.status()).toBe("Thinking");
    expect(test.held()).toBe(true);
    expect(test.ui.queryByRole("group", { name: "Unsent words" })).not.toBeNull();
    // Begins while it works and goes on while it speaks.
    await test.user.say("over");
    await test.answer("That is the public API.", 1);
    await test.user.say("there stop");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.status()).toBe("Answering");
    expect(test.held()).toBe(true);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    // The line was a lead-in. The work goes on after it.
    await test.finishSpeaking();
    await test.user.wait(PAUSE_MS * 2);
    expect(test.status()).toBe("Thinking");
    expect(test.sent()).toHaveLength(1);

    await test.done(1);
    await test.user.wait(2_000);
    expect(test.status()).toBe("Listening");
    expect(test.held()).toBe(false);
    await test.user.say("please");
    await test.user.wait(PAUSE_MS - 500);
    expect(test.sent()).toHaveLength(1);
    await test.user.wait(1_000);
    expect(test.sent().slice(1)).toEqual(["move that over[^1] there stop please"]);
    const kept = test
      .traced()
      .filter((event) => event.step === "heard" && event.reason === "agents-turn");
    expect(kept.length).toBeGreaterThan(0);
    for (const event of test.traced()) Schema.decodeUnknownSync(VoiceTraceEvent)(event);
  });

  it("sends the kept words also if the user says no more", async () => {
    using test = await working();
    await test.answer("That is the public API.", 1);
    await test.user.say("and move that");
    await test.user.wait(PAUSE_MS * 2);
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).toHaveBeenCalledOnce();
    await test.finishSpeaking();
    await test.user.wait(PAUSE_MS - 500);
    expect(test.prompt).toHaveBeenCalledOnce();
    await test.user.wait(1_500);
    expect(test.sent().slice(1)).toEqual(["and move that"]);
  });

  it("asks the end-of-speech model about them in the user's turn", async () => {
    const verdicts = [chosen("finished", 0.95), chosen("unfinished", 0.1)];
    const model = speechEndFixture(async () => verdicts.shift() ?? chosen("finished", 0.95));
    using test = await working({ speechEnd: model });
    await test.user.say("and then move");
    await test.answer("That is the public API.", 1);
    await test.user.wait(PAUSE_MS * 2);
    expect(model.asked()).toEqual(["what is this"]);
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(model.asked()).toEqual(["what is this", "and then move"]);
    expect(test.status()).toBe("Not finished yet?");
    expect(test.sent()).toHaveLength(1);
    await test.user.say("that");
    await test.user.wait(1_500);
    expect(test.sent().slice(1)).toEqual(["and then move that"]);
  });

  it.each(["works", "speaks"])("sends at once with Send while it %s", async (activity) => {
    using test = await working();
    if (activity === "speaks") await test.answer("That is the public API.", 1);
    await test.stroke();
    await test.user.say("no the other box");
    await test.user.wait(known);
    await click(test, "Send now");
    await test.user.wait(400);
    expect(test.stopPlayback).toHaveBeenCalledTimes(activity === "speaks" ? 1 : 0);
    // The work goes on, and the message joins it.
    expect(test.sent().slice(1)).toEqual(["no[^1] the other box"]);
    expect(test.status()).toBe("Thinking");
    expect(test.held()).toBe(false);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toHaveLength(2);
    // What follows is the answer to it.
    test.synthesize.mockClear();
    await test.answer("Ah, the queue.", 2);
    expect(test.spoken()).toEqual(["Ah, the queue."]);
  });

  it.each(["works", "speaks"])("drops the words with Clear while it %s", async (activity) => {
    using test = await working();
    if (activity === "speaks") await test.answer("That is the public API.", 1);
    await test.stroke();
    await test.user.say("move that");
    await test.user.wait(known);
    await click(test, "Clear what you said");
    expect(test.held()).toBe(false);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    if (activity === "works") await test.answer("That is the public API.", 1);
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toHaveLength(1);
    await test.user.say("draw a queue");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent().slice(1)).toEqual(["draw a queue"]);
  });

  it("keeps Cake's own voice out of the words, beside them", async () => {
    using test = await working();
    // Said before the voice, so these words are the user's although it says the same.
    await test.user.say("the message queue");
    await test.answer("That is the public interface of the message queue.", 1);
    await test.user.say("that is the public interface of");
    await test.user.say("a message queue");
    await test.user.wait(PAUSE_MS);
    await test.user.say("the public interface no I mean your other box");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(test.sent().slice(1)).toEqual(["the message queue no I mean your other box"]);
  });

  it("sends nothing when only Cake's own voice was heard", async () => {
    using test = await working();
    await test.answer("That is the public interface of the message queue.", 1);
    await test.user.say("that is the public interface of");
    await test.user.say("a message queue");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toHaveLength(1);
    expect(test.held()).toBe(false);
  });

  it("keeps the words over a mute, for what the user says after it", async () => {
    using test = await working();
    await test.answer("That is the public API.", 1);
    await test.user.say("move that");
    await click(test, "Mute");
    await test.user.say("private words");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toHaveLength(1);
    await click(test, "Unmute");
    await test.user.say("over there");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent().slice(1)).toEqual(["move that over there"]);
  });
});

describe.each(devices)("mute on the board in the $name", (host) => {
  const click = async (test: Awaited<ReturnType<typeof setup>>, name: string) => {
    await act(async () => test.ui.getByRole("button", { name }).click());
    // The microphone opens and closes at once, without waiting for sound.
    await act(async () => vi.advanceTimersByTimeAsync(0));
  };

  it("hears nothing before the first word, and shares its state with the chat", async () => {
    using test = await setup(host);
    const { conversationModeStore: voice } = test.root;
    await test.press("Voice mode");
    await click(test, "Mute");
    expect(test.status()).toBe("Muted");
    expect(voice.muted).toBe(true);
    expect(test.user.listening).toBe(false);
    await test.user.say("private words");
    await test.stroke();
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();

    // The chat's button changes the same state.
    await act(() => voice.setMuted(false));
    expect(test.status()).toBe("Listening");
    await act(() => voice.setMuted(true));
    expect(test.status()).toBe("Muted");

    await click(test, "Unmute");
    expect(test.user.listening).toBe(true);
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move[^1] this"]);
  });

  it("keeps words and marks from before and during the mute for the next spoken turn", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("move this");
    await test.stroke();
    // Muted in the middle of the speech, before the last word was recognized.
    await test.user.say("over there");
    await click(test, "Mute");
    await test.user.say("private words");
    await test.stroke();
    await test.pen.down();
    await test.user.wait(PAUSE_MS * 2);
    await test.pen.up();
    await test.user.wait(PAUSE_MS);
    expect(test.status()).toBe("Muted");
    expect(test.prompt).not.toHaveBeenCalled();

    // Silence after the unmute sends nothing either.
    await click(test, "Unmute");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.say("and rename it");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move this over[^1] there and[^2][^3] rename it"]);
    expect(test.composer.text).toBe("");
  });

  it("keeps a finished sentence that was not sent yet", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("draw a queue");
    await test.user.wait(PAUSE_MS - 500);
    await click(test, "Mute");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();
    await click(test, "Unmute");
    await test.user.say("please");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["draw a queue please"]);
  });

  it("cancels a late finished verdict and judges the combined turn after unmuting", async () => {
    const answer = Promise.withResolvers<ReturnType<typeof chosen>>();
    const model = speechEndFixture(() => answer.promise);
    using test = await setup({ ...host, speechEnd: model });
    await test.press("Voice mode");
    await test.user.say("move this");
    await test.user.wait(800);
    expect(model.asked()).toEqual(["move this"]);
    await click(test, "Mute");
    await act(async () => answer.resolve(chosen("finished", 0.95)));
    await test.user.wait(PAUSE_MS * 2);
    await click(test, "Unmute");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual([]);
    await test.user.say("to the right");
    await test.user.wait(1500);
    expect(model.asked()).toEqual(["move this", "move this to the right"]);
    expect(test.sent()).toEqual(["move this to the right"]);
  });

  it("keeps a turn that the widget was still preparing when muted", async () => {
    using test = await setup(host);
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.press("Voice mode");
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    await click(test, "Mute");
    await click(test, "Unmute");
    await act(async () => writing.resolve());
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual([]);
    await test.user.say("over here");
    await test.user.wait(PAUSE_MS + 500);
    // The widget had written the first part, so what was said later is a new paragraph.
    expect(test.sent()).toEqual(["move this\n\nover here"]);
  });

  it("keeps the last words when the user unmutes before they are recognized", async () => {
    using test = await setup(host);
    const { hearing } = test.root.conversationModeStore.props;
    const { recognize } = hearing;
    const recognizing = Promise.withResolvers<void>();
    vi.spyOn(hearing, "recognize").mockImplementation(async (request, options) => {
      await recognizing.promise;
      return recognize(request, options);
    });
    await test.press("Voice mode");
    await test.user.say("move this over there");
    await click(test, "Mute");
    await click(test, "Unmute");
    await test.stroke();
    await test.user.say("and rename it");
    await act(async () => recognizing.resolve());
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move this over there and[^1] rename it"]);
    const events = test.traced();
    expect(events.filter(({ step }) => step === "muted" || step === "unmuted")).toMatchObject([
      { step: "muted" },
      { step: "unmuted" },
    ]);
    expect(events.filter(({ step }) => step === "heard")).toMatchObject([
      { outcome: "to-widget", recognized: true },
      { outcome: "to-widget", recognized: true },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/move this|rename it/);
  });

  it("lets the answer play on, also when the user mutes while talking over it", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public API.", 1);
    test.stopPlayback.mockClear();
    await click(test, "Mute");
    expect(test.status()).toBe("Muted, answering");
    await test.stroke();
    await test.user.wait(1_000);
    await click(test, "Unmute");
    // An interruption needs four words, and the fourth is not recognized yet.
    await test.user.wait(600);
    await test.user.say("no I mean this");
    await click(test, "Mute");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.status()).toBe("Muted, answering");
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(test.prompt).toHaveBeenCalledOnce();

    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(1_000);
    expect(test.status()).toBe("Muted");
    await click(test, "Unmute");
    await test.user.say("one here");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()[1]).toBe("no[^1] I mean this one here");
  });

  it("lets answers play without a gap while the microphone hears nothing", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public API.", 1);
    test.stopPlayback.mockClear();
    test.play.mockClear();
    await click(test, "Mute");
    await test.user.wait(500);
    expect(test.user.listening).toBe(false);
    // An iPad stops the sound of a page that no longer records. A Mac doesn't.
    expect(test.user.recording).toBe(host.browserHost);
    const uploads = test.user.voiceMode.listen.mock.calls.length;
    await test.user.say("private words");
    expect(test.user.voiceMode.listen).toHaveBeenCalledTimes(uploads);

    expect(test.status()).toBe("Muted, answering");
    await test.finishSpeaking();
    await test.publish(true, {
      id: "more",
      renderKey: "more",
      kind: "text",
      role: "assistant",
      text: "It has two methods.",
      status: "complete",
    });
    await test.user.wait(100);
    expect(test.spoken().at(-1)).toBe("It has two methods.");
    expect(test.play).toHaveBeenCalled();
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(test.status()).toBe("Muted, answering");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(1_000);

    await click(test, "Unmute");
    expect(test.user.opened).toBe(host.browserHost ? 1 : 2);
    await test.user.say("thank you");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["what is this", "thank you"]);
  });

  it("keeps the last words of a mute that follows an unmute at once", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("move this");
    for (const name of ["Mute", "Unmute", "Mute", "Unmute", "Mute"]) await click(test, name);
    expect(test.user.listening).toBe(false);
    expect(test.user.recording).toBe(host.browserHost);
    await click(test, "Unmute");
    await test.user.say("over there");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move this over there"]);
    await click(test, "Mute");
    await click(test, "End voice mode");
    expect(test.user.recording).toBe(false);
  });

  it("does not say that it listens before the microphone is open", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await click(test, "Mute");
    // While muted the browser keeps the microphone, unless a call takes it.
    if (host.browserHost) await test.user.interrupt();
    const opening = Promise.withResolvers<void>();
    test.user.device.opening = opening.promise;
    await click(test, "Unmute");
    expect(test.status()).toBe("Starting");
    await act(async () => opening.resolve());
    expect(test.status()).toBe("Listening");
  });

  it("gives the words to the composer when the user ends voice mode while muted", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("not finished yet");
    await click(test, "Mute");
    await test.user.wait(500);
    await click(test, "End voice mode");
    expect(test.composer.text).toBe("not finished yet");
    const ended = test.traced().at(-1);
    expect(ended).toMatchObject({ step: "ended", reason: "user", peak: 0.102 });
    expect(ended?.step === "ended" && ended.speechMs).toBeGreaterThan(0);
    expect(test.prompt).not.toHaveBeenCalled();
    expect(test.status()).toBeUndefined();
  });
});

describe.each(checkedDevices)("Send and Clear on the board in the $name, $check", (host) => {
  const known = host.onlyMe ? VOICE_KNOWN_MS : 0;
  const controls = (test: Awaited<ReturnType<typeof setup>>) =>
    test.ui.queryByRole("group", { name: "Unsent words" });
  const click = async (test: Awaited<ReturnType<typeof setup>>, name: string) => {
    await act(async () => test.ui.getByRole("button", { name }).click());
    await act(async () => vi.advanceTimersByTimeAsync(0));
  };
  /** Says "move this over there" with a mark at "move", and stops in one of the states. */
  const states = ["listening", "in a pause", "holding an unfinished turn", "muted"] as const;
  const talk = async (state: (typeof states)[number]) => {
    const unfinished = state === "holding an unfinished turn";
    const verdicts = [chosen("unfinished", 0.1)];
    const model = speechEndFixture(async () => verdicts.shift() ?? chosen("finished", 0.95));
    const test = await setup({ ...host, ...(unfinished && { speechEnd: model }) });
    await test.press("Voice mode");
    await test.stroke();
    expect(controls(test)).toBeNull();
    // The end of the last word is not recognized yet.
    await test.user.say("move this over there");
    await test.user.wait(known);
    if (state === "in a pause") await test.user.wait(PAUSE_MS - 1_000);
    if (unfinished) {
      await test.user.wait(PAUSE_MS + 500);
      expect(test.status()).toBe("Not finished yet?");
    }
    if (state === "muted") await click(test, "Mute");
    expect(controls(test)).not.toBeNull();
    expect(test.sent()).toEqual([]);
    return test;
  };
  const goOn = async (test: Awaited<ReturnType<typeof setup>>, words: string) => {
    if (test.root.conversationModeStore.muted) await click(test, "Unmute");
    await test.user.say(words);
    await test.user.wait(PAUSE_MS + 500);
  };

  it.each(states)("sends every word once while %s", async (state) => {
    using test = await talk(state);
    await click(test, "Send now");
    await test.user.wait(400);
    expect(test.sent()).toEqual(["move[^1] this over there"]);
    expect(controls(test)).toBeNull();
    expect(test.root.conversationModeStore.muted).toBe(state === "muted");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toHaveLength(1);
    await goOn(test, "and rename it");
    expect(test.sent().slice(1)).toEqual(["and rename it"]);
    expect(test.composer.text).toBe("");
  });

  it.each(states)("clears every word and its marks while %s", async (state) => {
    using test = await talk(state);
    await click(test, "Clear what you said");
    expect(controls(test)).toBeNull();
    expect(test.status()).toBe(state === "muted" ? "Muted" : "Listening");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual([]);
    expect(test.root.conversationModeStore.muted).toBe(state === "muted");
    await goOn(test, "draw a queue");
    expect(test.sent()).toEqual(["draw a queue"]);
    expect(test.traced()).toContainEqual(
      expect.objectContaining({
        step: "heard",
        outcome: state === "listening" || state === "in a pause" ? "cleared" : "to-widget",
      }),
    );
  });

  it("has both also in the chat, and where the covered board keeps its state", async () => {
    using test = await setup(host);
    const { root } = test;
    await test.press("Voice mode");
    const outside = render(
      <StoreProvider store={root}>
        <ChatConversationControls
          conversation={root.conversationModeStore}
          target={root.sessionRegistry.findSession("planning")!.conversationTarget}
        />
        <HiddenWidgetRecordings />
      </StoreProvider>,
    );
    const pairs = () =>
      within(outside.container)
        .queryAllByRole("group", { name: "Unsent words" })
        .map((group) =>
          within(group)
            .getAllByRole("button")
            .map((button) => button.getAttribute("aria-label")),
        );
    const both = ["Clear what you said", "Send now"];
    expect(pairs()).toEqual([]);
    await test.stroke();
    await test.user.say("move this over there");
    await test.user.wait(known);
    expect(pairs()).toEqual([both]);
    // The chat covers the board, or the user has scrolled it away.
    await act(() => {
      root.widgetViewsStore.views[0]!.toolbarVisible = false;
    });
    expect(pairs()).toEqual([both, both]);
    await act(async () =>
      within(outside.container).getAllByRole("button", { name: "Send now" })[0]!.click(),
    );
    await test.user.wait(400);
    expect(test.sent()).toEqual(["move[^1] this over there"]);
    expect(pairs()).toEqual([]);
  });

  it("keeps what the user says after Send for the next turn", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("move this down");
    await test.user.wait(known);
    await click(test, "Send now");
    // The detector hears in pieces of 256 ms, and the press falls into one of them.
    await test.user.wait(300);
    await test.user.say("and then rename it");
    expect(test.sent()).toEqual(["move this down"]);
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move this down", "and then rename it"]);
  });

  it("stops a turn that the widget still writes with Clear, but not one that the user sent with a mute", async () => {
    using test = await setup(host);
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.press("Voice mode");
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    await click(test, "Clear what you said");
    expect(test.status()).toBe("Listening");
    await test.user.say("draw a queue");
    await test.user.wait(known);
    await click(test, "Send now");
    await test.user.wait(400);
    expect(test.status()).toBe("Sending");
    await click(test, "Mute");
    await act(async () => writing.resolve());
    await test.user.wait(300);
    expect(test.sent()).toEqual(["draw a queue"]);
  });

  /** A board like the drawing template: a picture of everything in each turn, and one of each mark. */
  const drawing = (test: Awaited<ReturnType<typeof setup>>) => {
    const offered: (readonly EarlierPicture[])[] = [];
    const png = (name: string, content: string) =>
      new File([Uint8Array.of(0x89, 0x50, 0x4e, 0x47), content], name, { type: "image/png" });
    test.api.pictures = ({ id, earlierImages, marks }) => {
      offered.push(earlierImages);
      return {
        images: [png("board.png", id)],
        userImages: marks ? [png("mark.png", id)] : [],
      };
    };
    return offered;
  };
  /** Says "move this" with a mark at "move", until the widget writes the message. */
  const writeTurn = async () => {
    const test = await setup(host);
    const offered = drawing(test);
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.press("Voice mode");
    await test.stroke();
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    return { test, offered, write: () => act(async () => writing.resolve()) };
  };
  const muteWhileWriting = async () => {
    const written = await writeTurn();
    await click(written.test, "Mute");
    return written;
  };
  /** The words with their marks, and the turn that each picture was drawn for. */
  const message = (test: Awaited<ReturnType<typeof setup>>, number: number) => {
    const { text, attachments, widgetMessage } = test.prompt.mock.calls[number - 1]![0];
    const drawnFor = (pictures: readonly Attachment[]) =>
      pictures.map((picture) =>
        picture.kind === "image"
          ? `${picture.name} ${atob(picture.data).match(/\d+$/)![0]}`
          : picture.kind,
      );
    return {
      words: text
        .replace(/<!--.*?-->/gs, "")
        .trim()
        .split(/\s+/)
        .join(" "),
      agent: drawnFor(attachments),
      user: drawnFor(widgetMessage?.userImages ?? []),
    };
  };

  it.each(["before", "after"])(
    "keeps the marks and pictures of a muted turn for Send, pressed %s the widget has written it",
    async (moment) => {
      const { test, write } = await muteWhileWriting();
      using _ = test;
      if (moment === "after") await write();
      await test.user.wait(PAUSE_MS * 2);
      expect(test.sent()).toEqual([]);
      await click(test, "Send now");
      await write();
      await test.user.wait(400);
      expect(test.prompt).toHaveBeenCalledOnce();
      expect(message(test, 1)).toEqual({
        words: "move[^1] this",
        agent: ["board.png 1"],
        user: ["mark.png 1"],
      });
      expect(controls(test)).toBeNull();

      await goOn(test, "thanks");
      expect(test.prompt).toHaveBeenCalledTimes(2);
      expect(message(test, 2)).toEqual({ words: "thanks", agent: ["board.png 2"], user: [] });
    },
  );

  /** The first turn was not sent, and its mark comes with the words and the mark of the second. */
  const bothTurns = {
    words: "move[^1] this over[^2] there",
    agent: ["board-1.png 1", "board.png 2"],
    user: ["mark-1.png 1", "mark.png 2"],
  };

  it("sends a muted turn with its marks and pictures together with the next spoken one", async () => {
    const { test, offered, write } = await muteWhileWriting();
    using _ = test;
    await click(test, "Unmute");
    await test.stroke();
    await test.user.say("over there");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual([]);
    await write();
    await test.user.wait(100);
    expect(test.prompt).toHaveBeenCalledOnce();
    expect(message(test, 1)).toEqual(bothTurns);

    // The widget knows its pictures by the names that it gave them.
    await test.answer("Done.", 1);
    await test.finishSpeaking();
    await test.done(1);
    await goOn(test, "thanks");
    expect(message(test, 2)).toEqual({ words: "thanks", agent: ["board.png 3"], user: [] });
    expect(offered.at(-1)).toEqual([{ turn: expect.stringMatching(/-2$/), name: "board.png" }]);
  });

  it("keeps the marks of every turn that a mute stops", async () => {
    const { test, write } = await muteWhileWriting();
    using _ = test;
    await write();
    await click(test, "Unmute");
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.stroke();
    await test.user.say("over there");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    await click(test, "Mute");
    await act(async () => writing.resolve());
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual([]);
    await click(test, "Send now");
    await test.user.wait(400);
    expect(test.prompt).toHaveBeenCalledOnce();
    expect(message(test, 1)).toEqual(bothTurns);
  });

  it.each(["before", "after"])(
    "clears a muted turn with its marks and pictures %s the widget has written it",
    async (moment) => {
      const { test, write } = await muteWhileWriting();
      using _ = test;
      if (moment === "after") await write();
      await click(test, "Clear what you said");
      await write();
      await goOn(test, "draw a queue");
      expect(test.prompt).toHaveBeenCalledOnce();
      expect(message(test, 1)).toEqual({ words: "draw a queue", agent: ["board.png 2"], user: [] });
    },
  );

  it("asks the widget again if it could not write a muted turn", async () => {
    using test = await setup(host);
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.press("Voice mode");
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    await click(test, "Mute");
    await act(async () => writing.reject(new Error("The picture failed.")));
    test.api.writing = undefined;
    await goOn(test, "over there");
    expect(test.sent()).toEqual(["move this over there"]);
  });

  it("sends the turn that the widget writes when the user speaks again", async () => {
    const { test, write } = await writeTurn();
    using _ = test;
    await test.stroke();
    await test.user.say("over there");
    await write();
    await test.user.wait(PAUSE_MS + 500);
    expect(test.prompt).toHaveBeenCalledTimes(2);
    expect(message(test, 1)).toEqual({
      words: "move[^1] this",
      agent: ["board.png 1"],
      user: ["mark.png 1"],
    });
    expect(message(test, 2)).toEqual({
      words: "over[^2] there",
      agent: ["board.png 2"],
      user: ["mark.png 2"],
    });
  });

  it("gives cleared words to nobody when voice mode ends before they are recognized", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("move this over there");
    await click(test, "Clear what you said");
    await click(test, "End voice mode");
    await test.user.wait(1_000);
    expect(test.composer.text).toBe("");
    expect(test.sent()).toEqual([]);
  });
});

describe.each(devices)("end of speech on a board in the $name", (host) => {
  it("sends a finished turn after one second, unless the user is drawing", async () => {
    const model = speechEndFixture(async () => chosen("finished", 0.9));
    using test = await setup({ ...host, speechEnd: model });
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(700);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.wait(700);
    expect(test.sent()).toEqual(["what is this"]);

    await test.user.say("and this");
    await test.pen.down();
    await test.user.wait(1_500);
    expect(test.sent()).toHaveLength(1);
    await test.pen.up();
    await test.user.wait(1_200);
    expect(test.sent()[1]).toBe("and this [^1 later]");
    expect(model.asked()).toEqual(["what is this", "and this"]);
    if (host.browserHost) {
      const pauses = test.user.voiceMode.recognize.mock.calls.filter(([input]) => input.flush);
      expect(pauses).toHaveLength(2);
      for (const [input] of pauses) expect(input).toMatchObject({ wordTimes: true, final: false });
    }
  });

  it("waits for the rest of an unfinished turn, and asks about it", async () => {
    const answers = [chosen("unfinished", 0.1), chosen("finished", 0.9)];
    const model = speechEndFixture(async () => answers.shift()!);
    using test = await setup({ ...host, speechEnd: model });
    await test.press("Voice mode");
    await test.user.say("move this to");
    await test.user.wait(PAUSE_MS - 500);
    expect(test.status()).toBe("Listening");
    await test.user.wait(1_000);
    expect(test.status()).toBe("Not finished yet?");
    await test.stroke();
    await test.user.wait(PAUSE_MS * 4);
    expect(test.prompt).not.toHaveBeenCalled();
    expect(test.cue).toHaveBeenCalledTimes(1);
    await test.user.say("the left");
    expect(test.status()).toBe("Listening");
    await test.user.wait(1_500);
    expect(test.sent()).toEqual(["move this to the[^1] left"]);
    expect(model.asked()).toEqual(["move this to", "move this to the left"]);
  });

  it("sends an unfinished turn with Send now, and a failed check after the usual pause", async () => {
    const model = speechEndFixture(async () => chosen("unfinished", 0.1));
    using test = await setup({ ...host, speechEnd: model });
    await test.press("Voice mode");
    await test.user.say("move this to");
    await test.user.wait(PAUSE_MS + 500);
    await act(async () => test.ui.getByRole("button", { name: "Send now" }).click());
    await test.user.wait(300);
    expect(test.sent()).toEqual(["move this to"]);
    expect(test.ui.queryByRole("button", { name: "Send now" })).toBeNull();

    model.provider.mockRejectedValue(new Error("fetch failed"));
    await test.user.say("and rename it");
    await test.user.wait(PAUSE_MS - 500);
    expect(test.sent()).toHaveLength(1);
    await test.user.wait(1_000);
    expect(test.sent()[1]).toBe("and rename it");
  });

  it("gives an unfinished turn to the composer, which goes on asking, when the widget closes", async () => {
    const model = speechEndFixture(async () => chosen("unfinished", 0.1));
    using test = await setup({ ...host, speechEnd: model });
    await test.press("Voice mode");
    await test.user.say("move this to");
    await test.user.wait(PAUSE_MS + 500);
    await test.close();
    expect(test.composer.text).toBe("move this to");
    expect(test.root.conversationModeStore.waitingForMore).toBe(true);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();
    await act(async () => test.root.conversationModeStore.sendNow());
    await test.user.wait(300);
    expect(test.prompt).toHaveBeenCalledTimes(1);
  });
});

describe("voice mode of the browser app", () => {
  const host = { browserHost: true };

  it("judges the last word of a remote chat pause and keeps the same draft across a mute", async () => {
    const answers = [chosen("unfinished", 0.02), chosen("finished", 0.98)];
    const model = speechEndFixture(async () => answers.shift()!);
    using test = await setup({ ...host, speechEnd: model });
    const { recognize } = test.user.voiceMode;
    const mac = recognize.getMockImplementation()!;
    recognize.mockImplementation(async (input, options) => {
      const heard = await mac(input, options);
      // Progressive recognition alone is a word behind.
      return input.final || input.flush
        ? heard
        : { text: heard.text.split(" ").slice(0, -1).join(" ") };
    });
    const voice = test.root.conversationModeStore;
    await act(() =>
      voice.enter(test.root.sessionRegistry.findSession("planning")!.conversationTarget),
    );
    await test.user.say("move this to");
    await test.user.wait(PAUSE_MS + 600);
    expect(model.asked()).toEqual(["move this to"]);
    expect(voice.waitingForMore).toBe(true);
    expect(test.composer.text).toBe("move this to");
    await act(() => voice.setMuted(true));
    await test.user.wait(PAUSE_MS * 3);
    await act(() => voice.setMuted(false));
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual([]);
    await test.user.say("the right");
    await test.user.wait(1500);
    expect(model.asked()).toEqual(["move this to", "move this to the right"]);
    expect(test.sent()).toEqual(["move this to the right"]);
  });

  it("closes the microphone if the connection drops before the Mac starts listening", async () => {
    using test = await setup(host);
    const opening = Promise.withResolvers<void>();
    test.user.device.opening = opening.promise;
    await test.press("Voice mode");
    await test.connect(false);
    await act(async () => opening.resolve());
    expect(test.status()).toBe("Starting");
    expect(test.user.listening).toBe(true);
    await test.user.wait(16_000);
    expect(test.user.listening).toBe(false);
    expect(document.body.textContent).toContain("Cake can't reach your Mac");
    await test.connect(true);
    await test.user.wait(500);
    expect(test.user.listening).toBe(false);
    expect(test.prompt).not.toHaveBeenCalled();
  });

  it("keeps the words of a short time without a connection, and sends them after it", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("move this");
    await test.connect(false);
    await test.user.say("over there");
    await test.stroke();
    await test.user.wait(PAUSE_MS + 2_000);
    expect(test.user.listening).toBe(true);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.connect(true);
    await test.user.wait(500);
    expect(test.sent()).toEqual(["move this over there [^1 later]"]);
    expect(test.status()).toBe("Thinking");
  });

  it("asks again when an answer of the Mac is lost, without hearing anything twice", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    test.user.mac.lostAnswers = 3;
    await test.user.say("draw a queue");
    test.user.mac.lostAnswers = 3;
    await test.user.say("and rename it");
    await test.user.wait(PAUSE_MS + 1_000);
    expect(test.sent()).toEqual(["draw a queue and rename it"]);
  });

  it("goes on when Cake restarts in the middle of a sentence", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.wait(3_000);
    await test.user.say("draw a queue");
    await test.connect(false);
    test.user.mac.restart();
    await test.user.say("between");
    await test.connect(true);
    await test.user.say("these two");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["draw a queue between these two"]);
  });

  it("closes the microphone when the Mac stays away, and keeps every word", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.connect(false);
    await test.user.say("draw a queue");
    await test.user.wait(16_000);
    expect(test.user.recording).toBe(false);
    expect(test.status()).toBe("Muted");
    expect(document.body.textContent).toContain("Cake can't reach your Mac");
    await test.user.wait(5 * 60_000);
    await test.connect(true);
    await test.user.wait(PAUSE_MS * 2);
    // Nothing is sent by itself after such a long time.
    expect(test.prompt).not.toHaveBeenCalled();
    await act(async () => test.ui.getByRole("button", { name: "Unmute" }).click());
    await test.user.say("please");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["draw a queue please"]);
  });

  it("keeps the marks of a turn that the widget writes when the Mac stays away", async () => {
    using test = await setup(host);
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.press("Voice mode");
    await test.stroke();
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    await test.connect(false);
    await test.user.wait(16_000);
    expect(test.status()).toBe("Muted");
    await act(async () => writing.resolve());
    await test.connect(true);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual([]);
    await act(async () => test.ui.getByRole("button", { name: "Unmute" }).click());
    await test.user.say("please");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move[^1] this\n\nplease"]);
  });

  it("sends a turn once with its marks when a call takes the microphone while the widget writes", async () => {
    using test = await setup(host);
    const writing = Promise.withResolvers<void>();
    test.api.writing = writing.promise;
    await test.press("Voice mode");
    await test.stroke();
    await test.user.say("move this");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Sending");
    await test.user.interrupt();
    expect(test.user.listening).toBe(false);
    await act(async () => writing.resolve());
    await test.user.wait(PAUSE_MS);
    expect(test.sent()).toEqual(["move[^1] this"]);
    await test.user.say("thanks");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["move[^1] this", "thanks"]);
  });

  it("leaves words in the composer when the user ends it without a connection", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.connect(false);
    await test.user.say("draw a queue");
    await act(async () => test.ui.getByRole("button", { name: "End voice mode" }).click());
    await test.user.wait(200);
    expect(test.user.listening).toBe(false);
    await test.connect(true);
    await test.user.wait(500);
    expect(test.composer.text).toBe("draw a queue");
    expect(test.prompt).not.toHaveBeenCalled();
  });

  it("opens the microphone again after a call, and keeps the words from before it", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("draw a queue");
    await test.user.interrupt();
    expect(test.user.listening).toBe(false);
    await test.user.wait(1_000);
    expect(test.user.opened).toBe(2);
    expect(test.status()).toBe("Listening");
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.say("between these two");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["draw a queue between these two"]);
  });

  it("ends here when another device starts it, and says where", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    expect(test.hold).toHaveBeenCalledOnce();
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public API.", 1);
    test.stopPlayback.mockClear();
    await test.user.say("not finished");
    await test.takeOver("mac");
    await test.user.wait(200);
    expect(test.stopPlayback).toHaveBeenCalled();
    expect(test.user.listening).toBe(false);
    expect(test.status()).toBeUndefined();
    expect(document.body.textContent).toContain("Voice mode ended because it started on your Mac.");
    // A later part of the answer stays silent here.
    test.synthesize.mockClear();
    await test.answer("It has two methods.", 1);
    expect(test.synthesize).not.toHaveBeenCalled();
  });
});

describe.each(devices)("words that nobody said, in the microphone of the $name", (host) => {
  // Measured with the real engine: a cough, a knock, and the end of Cake's own voice.
  const cough = { confidence: 0.21, speech: 0.02 };
  const knock = { confidence: 0.61, speech: 0.01 };
  const leftover = { confidence: 0.19, speech: 0.05 };
  const heard = (test: Awaited<ReturnType<typeof setup>>) =>
    test.traced().flatMap((event) => (event.step === "heard" ? [event] : []));

  it("are not sent, and the voice log says why without the words", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("Yeah.", cough);
    await test.user.wait(PAUSE_MS * 2);
    await test.user.say("Okay.", knock);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();
    expect(heard(test)).toMatchObject([
      { outcome: "noise", recognized: false, confidence: 21, speech: 2 },
      { outcome: "noise", recognized: false, confidence: 61, speech: 1 },
    ]);
    for (const event of test.traced()) Schema.decodeUnknownSync(VoiceTraceEvent)(event);
    expect(JSON.stringify(test.traced())).not.toMatch(/Yeah|Okay/);
  });

  it("are not sent either when a discard filter names them", async () => {
    using test = await setup(host);
    const filter = { text: "Thank you", matchCase: false };
    if (host.browserHost) test.user.filters.discard.push(filter);
    else test.root.speechInputSettingsStore.setDiscardFilters([filter]);
    await test.press("Voice mode");
    await test.user.say("thank you");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.prompt).not.toHaveBeenCalled();
    expect(heard(test)).toMatchObject([{ outcome: "discarded" }]);
    await test.user.say("thank you that works");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["thank you that works"]);
  });

  it("don't reach the message that the user speaks after them", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("Yeah.", cough);
    await test.user.wait(PAUSE_MS + 500);
    await test.user.say("make this one red");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["make this one red"]);
  });

  it.each([
    { name: "a normal yes", word: "Yes.", proof: { confidence: 0.6, speech: 0.61 } },
    { name: "a very quiet yes", word: "Yes.", proof: { confidence: 0.55, speech: 0.17 } },
    { name: "an unclear yeah", word: "Yeah.", proof: { confidence: 0.28, speech: 0.6 } },
    { name: "a no", word: "No.", proof: { confidence: 0.35, speech: 0.44 } },
  ])("lets $name through", async ({ word, proof }) => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say(word, proof);
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual([word]);
    expect(heard(test)).toMatchObject([
      { outcome: "to-widget", confidence: Math.round(proof.confidence * 100) },
    ]);
  });

  it("don't interrupt an answer, and a real stop does", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public interface of the message queue.", 1);
    test.stopPlayback.mockClear();
    await test.user.say("Wait.", leftover);
    await test.user.wait(PAUSE_MS + 500);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(heard(test).at(-1)).toMatchObject({ outcome: "noise" });
    await test.user.say("Stop.", { confidence: 0.58, speech: 0.5 });
    await test.user.wait(1_000);
    expect(test.stopPlayback).toHaveBeenCalled();
  });

  it("neither end the waiting for an unfinished sentence nor reach the end-of-speech model", async () => {
    const answers = [chosen("unfinished", 0.1), chosen("finished", 0.9)];
    const model = speechEndFixture(async () => answers.shift()!);
    using test = await setup({ ...host, speechEnd: model });
    await test.press("Voice mode");
    await test.user.say("move this to");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.status()).toBe("Not finished yet?");
    await test.user.say("Yeah.", cough);
    expect(test.status()).toBe("Not finished yet?");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.status()).toBe("Not finished yet?");
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.say("the left side");
    await test.user.wait(1_500);
    expect(test.sent()).toEqual(["move this to the left side"]);
    expect(model.asked()).toEqual(["move this to", "move this to the left side"]);
  });
});

describe.each(devices)("people nearby, in the microphone of the $name", (host) => {
  const enterChat = (test: Awaited<ReturnType<typeof setup>>) =>
    act(() =>
      test.root.conversationModeStore.enter(
        test.root.sessionRegistry.findSession("planning")!.conversationTarget,
      ),
    );
  const places = [
    {
      place: "on a board",
      enter: (test: Awaited<ReturnType<typeof setup>>) => test.press("Voice mode"),
    },
    { place: "in the chat", enter: enterChat },
  ];

  it.each(places)(
    "don't get into the message or keep it from being sent $place",
    async ({ enter }) => {
      using test = await setup({ ...host, onlyMe: true });
      await enter(test);
      await test.user.othersSay("did you see Peter");
      await test.user.say("make this one red");
      // They go on without a break, for longer than the pause before sending.
      await test.user.othersSay("well Maria wants to go there now so we should");
      await test.user.othersSay("figure out who picks up dinner");
      expect(test.sent()).toEqual(["make this one red"]);
      await test.user.wait(PAUSE_MS * 2);
      await test.user.say("and this blue");
      await test.user.wait(PAUSE_MS + 500);
      expect(test.sent()).toEqual(["make this one red", "and this blue"]);
      expect(test.composer.text).toBe("");

      await act(() => test.root.conversationModeStore.exit());
      const [ended] = test.traced().flatMap((event) => (event.step === "ended" ? [event] : []));
      expect(ended!.otherVoicesMs).toBeGreaterThan(5_000);
      for (const event of test.traced()) Schema.decodeUnknownSync(VoiceTraceEvent)(event);
    },
  );

  it.each(places)("don't interrupt an answer $place, and the user does", async ({ enter }) => {
    using test = await setup({ ...host, onlyMe: true });
    await enter(test);
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer("That is the public interface of the message queue.", 1);
    test.stopPlayback.mockClear();
    await test.user.othersSay("stop it Peter that is not funny at all");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    await test.user.say("wait I mean this one here");
    await test.user.wait(1_000);
    expect(test.stopPlayback).toHaveBeenCalled();
    await test.user.wait(PAUSE_MS);
    expect(test.sent()).toEqual(["what is this", "wait I mean this one here"]);
  });

  it("are heard as before when everyone is allowed", async () => {
    using test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("make this one red");
    await test.user.othersSay("and Peter too");
    await test.user.wait(PAUSE_MS - 500);
    expect(test.prompt).not.toHaveBeenCalled();
    await test.user.wait(1_000);
    expect(test.sent()).toEqual(["make this one red and Peter too"]);
    expect(test.user.prepared).toBe(0);
  });

  it("keep the user's last words when the microphone closes before the voice is known", async () => {
    using test = await setup({ ...host, onlyMe: true });
    await enterChat(test);
    await test.user.say("yes");
    await act(() => test.root.conversationModeStore.setMuted(true));
    await test.user.wait(PAUSE_MS);
    expect(test.composer.text).toBe("yes");
  });

  it("are not in the words that the user sends or clears before the voice is known", async () => {
    using test = await setup({ ...host, onlyMe: true });
    const click = async (name: string) => {
      await act(async () => test.ui.getByRole("button", { name }).click());
      await test.user.wait(400);
    };
    await test.press("Voice mode");
    await test.user.othersSay("Peter is here");
    await test.user.say("yes please");
    await test.user.wait(600);
    // Of the last word nobody knows yet whose it is.
    await test.user.say("now");
    await click("Send now");
    await test.user.wait(600);
    expect(test.sent()).toEqual(["yes please now"]);
    await test.user.say("no not this");
    await test.user.wait(600);
    await test.user.say("that");
    await click("Clear what you said");
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual(["yes please now"]);
    await test.user.othersSay("well Maria wants to go");
    await test.user.say("make this red");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["yes please now", "make this red"]);
  });

  it("are not kept with the user's words during an answer that speech can't interrupt", async () => {
    using test = await setup({ ...host, onlyMe: true });
    await test.letSpeechInterrupt(false);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.user.othersSay("did Peter call");
    await test.user.say("and name it");
    await test.answer("That is the public API.", 1);
    await test.user.othersSay("well Maria is here");
    await test.user.say("please");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.sent()).toEqual(["what is this", "and name it please"]);
  });

  it("are never let in by a check that cannot run", async () => {
    using test = await setup({ ...host, onlyMe: true });
    const { conversationModeStore: voice } = test.root;
    const shown = () => document.body.textContent;
    test.user.voices.failure = "The voices could not be checked.";
    await enterChat(test);
    expect(voice.phase).toBe("error");
    expect(test.user.listening).toBe(false);
    expect(shown()).toContain("The voices could not be checked.");

    // It works again, and then fails while the user talks.
    delete test.user.voices.failure;
    await enterChat(test);
    expect(voice.phase).toBe("active");
    await test.user.say("make this");
    test.user.voices.failure = "The check stopped.";
    await test.user.othersSay("Maria wants to go");
    await test.user.wait(PAUSE_MS * 2);
    expect(voice.phase).toBe("error");
    expect(test.user.listening).toBe(false);
    expect(shown()).toContain("The check stopped.");
    expect(voice.stopNotice("planning")).toContain("The check stopped.");
    expect(test.sent()).toEqual([]);
    expect(test.composer.text).not.toMatch(/Maria|wants/);
  });
});

describe("the setting Allowed voices, in voice mode of a desktop window", () => {
  it("blocks voice mode while nobody is allowed, and says where to choose", async () => {
    using test = await setup();
    test.user.voices.library = { ...onlyMyVoice, selection: [] };
    await test.press("Voice mode");
    expect(test.root.conversationModeStore.phase).toBe("error");
    expect(test.user.opened).toBe(0);
    expect(document.body.textContent).toContain("No voice is allowed yet.");
  });

  it("applies at once, also when another window changes it", async () => {
    using test = await setup();
    const { dictationStore, conversationModeStore: voice } = test.root;
    await test.press("Voice mode");
    await test.user.othersSay("Peter is here");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["Peter is here"]);

    test.user.voices.library = onlyMyVoice;
    await act(async () =>
      dictationStore.applyState({ ...installedDictationState, voicesRevision: 1 }),
    );
    await test.user.wait(500);
    expect(voice).toMatchObject({ phase: "active", listening: true });
    await test.user.othersSay("Maria wants to go");
    await test.user.say("make this one red");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()).toEqual(["Peter is here", "make this one red"]);

    // A list that can't be read any more allows nobody.
    test.user.voices.locked = "The voices are locked.";
    await act(async () =>
      dictationStore.applyState({ ...installedDictationState, voicesRevision: 2 }),
    );
    await test.user.othersSay("who is there");
    await test.user.wait(PAUSE_MS + 500);
    expect(voice.phase).toBe("error");
    expect(test.user.listening).toBe(false);
    expect(document.body.textContent).toContain("The voices are locked.");
    expect(test.sent()).toHaveLength(2);
  });
});

describe.each(devices)("Cake's own voice in the microphone of the $name", (host) => {
  async function answering(answer: string) {
    const test = await setup(host);
    await test.press("Voice mode");
    await test.user.say("what is this");
    await test.user.wait(PAUSE_MS + 500);
    await test.answer(answer, 1);
    test.stopPlayback.mockClear();
    return test;
  }

  it("is no interruption and no turn", async () => {
    using test = await answering("That is the public interface of the message queue.");
    await test.user.say("that is the public interface of");
    // The recognizer gets a word wrong.
    await test.user.say("a message queue");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(PAUSE_MS * 2);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(test.prompt).toHaveBeenCalledOnce();
    expect(test.seen()).toBe("on listening 1 1");
  });

  it("is no interruption when the recognizer first invents an end for it", async () => {
    using test = await answering("The answer goes back although the picture leaves that out.");
    const { hearing } = test.root.conversationModeStore.props;
    const { recognize } = hearing;
    // It repeats the invented words once, as the real one does.
    let invented: string | undefined;
    let times = 0;
    vi.spyOn(hearing, "recognize").mockImplementation(async (request, options) => {
      const heard = await recognize(request, options);
      if (request.final || heard.text.split(" ").length < 3 || times === 2) return heard;
      times += 1;
      invented ??= `${heard.text} is a very important`;
      return { text: invented };
    });
    await test.user.say("goes back although the picture");
    await test.user.say("leaves that out");
    await test.user.wait(PAUSE_MS);
    expect(times).toBe(2);
    expect(test.stopPlayback).not.toHaveBeenCalled();
    expect(test.prompt).toHaveBeenCalledOnce();
  });

  it("lets the user interrupt although the microphone also hears it", async () => {
    using test = await answering("The answer goes back although the picture leaves that out.");
    await test.user.say("the answer goes no I mean the other box");
    await test.user.wait(1_500);
    expect(test.stopPlayback).toHaveBeenCalled();
    expect(test.status()).toBe("Listening");
  });

  it("does not hide the user, who speaks over it", async () => {
    using test = await answering("That is the public interface of the message queue.");
    await test.user.say("that is the public");
    await test.user.say("stop I mean the other box");
    await test.user.wait(500);
    expect(test.stopPlayback).toHaveBeenCalled();
    await test.user.wait(PAUSE_MS);
    expect(test.sent()[1]).toContain("stop I mean the other box");
  });

  it.each([
    { name: "at once", hum: "hmm", before: "", pause: 1_000 },
    { name: "after a word over the voice", hum: "hmm", before: "hmm", pause: 1_000 },
    { name: "after words that were too few", hum: "hmm hmm", before: "hmm hmm", pause: 2_400 },
  ])(
    "does not swallow a question that follows its last words $name",
    async ({ hum, before, pause }) => {
      using test = await answering("That is the public interface of the message queue.");
      // The end of the voice is too unclear for words, or the user only hums.
      vi.spyOn(test.root.conversationModeStore.props.hearing, "recognize").mockResolvedValueOnce({
        text: before,
      });
      await test.user.say(hum);
      await test.user.wait(300);
      await test.finishSpeaking();
      await test.done(1);
      await test.user.wait(pause);
      // It takes the recognizer a while to hear three words.
      await test.user.say("please");
      await test.user.wait(1_500);
      await test.user.say("explain the arrow");
      await test.user.wait(PAUSE_MS + 500);
      expect(test.stopPlayback).not.toHaveBeenCalled();
      expect(test.sent()[1]).toMatch(/please explain the arrow$/);
    },
  );

  it("is what the user says when they answer in the same words later", async () => {
    using test = await answering("Do you want the public one or the private one?");
    await test.finishSpeaking();
    await test.done(1);
    await test.user.wait(1_500);
    await test.user.say("the public one");
    await test.user.wait(PAUSE_MS + 500);
    expect(test.sent()[1]).toBe("the public one");
  });
});
