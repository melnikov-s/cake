/** @vitest-environment jsdom */
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ArtifactRecord } from "../../../src/contracts/artifacts/artifact-contract";
import { decodeArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { AppNotifications } from "../../../src/renderer/components/app-notifications";
import { ArtifactHost } from "../../../src/renderer/components/artifact-host";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import type { SpeechPlayback } from "../../../src/renderer/speech/playback";
import { boardWidget } from "../../fixtures/board-widget";
import { speechOutputSettings } from "../../helpers/speech-output";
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

interface BoardApi {
  start(): Promise<unknown>;
  /** The message of a turn waits for this. */
  writing?: Promise<void>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup({ browserHost = false, activeSession = "planning" } = {}) {
  const user = liveMicrophone();
  const widgets = runningWidgets(boardWidget);
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make(crypto.randomUUID()),
  );
  /** The voice speaks until the test lets it finish. */
  let spoken = Promise.withResolvers<void>();
  const stopPlayback = vi.fn(() => spoken.resolve());
  const play = vi.fn(async () => {});
  const playback: SpeechPlayback = {
    start: async () => {},
    enqueue: play,
    drain: () => spoken.promise,
    stop: stopPlayback,
  };
  const synthesize = vi.fn<Client["speechOutput"]["synthesize"]>(async (_request, consume) =>
    consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" }),
  );
  const fixture = createRendererStoreFixture({
    browserHost,
    microphone: user.microphone,
    speechPlayback: playback,
    projects: [projectRecord({ path: "/project" })],
    sessions: ["planning", "release"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project", title: sessionId }),
    ),
    client: {
      dictation: user.dictation,
      speechOutput: { synthesize, trace: async () => {} },
      inlineWidgets: { open: widgets.open },
      sessionChats: { prompt },
      electron: { setFullscreenSurfaceOpen: async () => undefined },
      artifacts: {
        stateRead: async () => ({ lineageId, version: 0, value: null }),
        catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
        reportViewing: async () => undefined,
      },
    },
  });
  const { root } = fixture;
  root.speechSettingsStore.applySettings(speechOutputSettings());
  const session = root.sessionRegistry.load("planning", "/project");
  root.sessionRegistry.load("release", "/project");
  root.navigationStore.selectProjectSession(activeSession);
  root.projectWorkbenchStore.showLoadedSession(activeSession);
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
          sessionId: "planning",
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
          openedFrom="planning"
          inlineWidgets={root.inlineWidgetStore}
        />
        <AppNotifications />
      </StoreProvider>
    </StoreProvider>,
  );
  const { page } = await widgets.within(view.container);
  const ui = within(view.container);
  await waitFor(() => expect(ui.getByRole("button", { name: "Voice mode" })).toBeTruthy());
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
    api,
    ui,
    press,
    prompt,
    synthesize,
    play,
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
    status: () =>
      ui.queryByRole("group", { name: "Voice mode in Board" })?.querySelector("[data-activity]")
        ?.textContent,
    sent: () => prompt.mock.calls.map(([message]) => message.text.split("-->\n\n").at(-1)),
    /** The agent takes the last message and answers it, still at work. */
    async answer(text: string, turn: number) {
      const message = prompt.mock.calls[turn - 1]![0];
      await publish(true, {
        id: `user-${turn}`,
        entryId: `user-${turn}`,
        kind: "text",
        role: "user",
        text: message.text,
        status: "complete",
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
    },
  };
}

it("sends words with the marks between them once the user is quiet and the pen is up", async () => {
  using test = await setup();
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

  await test.answer("Moved.", 1);
  await test.finishSpeaking();
  await test.done(1);
  await test.user.wait(1_000);
  await test.user.say("and rename it");
  await test.user.wait(PAUSE_MS + 500);
  expect(test.sent()[1]).toBe("and rename it");
});

it("sends what is drawn after the last word with this turn and again with the next", async () => {
  using test = await setup();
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
  using test = await setup();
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
  using test = await setup();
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
  using test = await setup();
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
  using test = await setup();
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

it("counts a turn as answered only when the agent is done and its voice is silent", async () => {
  using test = await setup();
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
  using test = await setup();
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
  using test = await setup();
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
    using test = await setup();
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
  using test = await setup();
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
  using test = await setup();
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

it.each([
  [{ browserHost: true }, "Voice mode is not available in the web app yet."],
  [{ activeSession: "release" }, "Open this from the chat that you want to talk to."],
])("says why it can't start (%o)", async (options, reason) => {
  using test = await setup(options);
  await test.press("Voice mode");
  expect(document.body.textContent).toContain(reason);
  expect(test.user.listening).toBe(false);
});
