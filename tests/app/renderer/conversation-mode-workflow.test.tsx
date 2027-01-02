/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { installedDictationState } from "../../helpers/dictation";
import { detectFixtureSpeech } from "../../helpers/speech-detection";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceTraceEvent } from "../../../src/contracts/speech/voice-trace";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { voiceDiagnosticReport } from "../../../src/renderer/speech/diagnostics";
import {
  createLiveMessageProjector,
  partsFromMessage,
} from "../../../src/services/pi/runtime/message-projection";
import { withVoiceLine } from "../../../src/services/integrations/voice-guidance";
import { projectConversationDisplay } from "../../../src/services/pi/runtime/conversation-display-projection";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import type { Microphone } from "../../../src/renderer/dictation/microphone";
import type { SpeechPlayback } from "../../../src/renderer/speech/playback";
import { Chat } from "../../../src/renderer/components/chat";
import { SettingsSpeechSection } from "../../../src/renderer/components/settings-speech-section";
import { SettingsSpeechInputSection } from "../../../src/renderer/components/settings-speech-input-section";
import { speechOutputSettings, localSpeechState } from "../../helpers/speech-output";
import { SettingsDictationSection } from "../../../src/renderer/components/settings-dictation-section";
import { ToastHost } from "../../../src/renderer/components/toast-host";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { snapshot as conversationSnapshot } from "./conversation-window-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { speechCleanupFixture } from "../helpers/speechCleanup";
import { chosen, speechEndFixture } from "../helpers/speechEnd";
import { liveMicrophone } from "./fixtures/live-microphone";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** The transcript list finishes its scroll settling in animation frames and may then arm a 2s
 * fallback timer. Let those frames run before checking conversation-mode timers. */
function settleTranscriptFrames() {
  return act(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
const assistant = (
  text: string,
  status: "streaming" | "complete" = "streaming",
  id = "answer",
): Extract<UiPart, { kind: "text" }> => ({
  id,
  renderKey: id === "history" ? "history" : "reply-1",
  kind: "text",
  role: "assistant",
  text,
  status,
});
const consumed = (id = "input"): Extract<UiPart, { kind: "text" }> => ({
  id,
  entryId: id,
  kind: "text",
  role: "user",
  text: "New request",
  status: "complete",
});
function fixture(
  options: {
    prepare?: Client["dictation"]["prepare"];
    transcribe?: Client["dictation"]["transcribe"];
    postProcess?: Client["workspaces"]["postProcessDictation"];
    speechEnd?: ReturnType<typeof speechEndFixture>;
    detectSpeech?: Client["dictation"]["detectSpeech"];
    synthesize?: Client["speechOutput"]["synthesize"];
    enqueue?: SpeechPlayback["enqueue"];
    drain?: SpeechPlayback["drain"];
    mark?: SpeechPlayback["mark"];
    microphoneError?: Error;
    openMicrophone?: Microphone["open"];
    streaming?: boolean;
    snapshot?: StoreSnapshot;
    /** Whether speech interrupts answers. Most of these tests are about that. It is off by default. */
    interruptions?: boolean;
  } = {},
) {
  let onAudio: ((samples: Float32Array) => void) | undefined;
  let dropMicrophone: (() => void) | undefined;
  const trace = vi.fn<Client["speechOutput"]["trace"]>(async () => {});
  const stopCapture = vi.fn();
  const microphone: Microphone = {
    open: vi.fn(async (callback, signal, deviceId, onEnded) => {
      if (options.microphoneError) throw options.microphoneError;
      onAudio = callback;
      dropMicrophone = onEnded;
      if (options.openMicrophone)
        return options.openMicrophone(callback, signal, deviceId, onEnded);
      return { stop: stopCapture, finish: async () => {}, discardPending: async () => {} };
    }),
    devices: async () => [],
  };
  const playback: SpeechPlayback = {
    start: vi.fn(async () => {}),
    enqueue: vi.fn(options.enqueue ?? (async () => {})),
    drain: vi.fn(options.drain ?? (async () => {})),
    mark: options.mark,
    cue: vi.fn(),
    stop: vi.fn(),
  };
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const abort = vi.fn<Client["sessionChats"]["abort"]>(async () => {});
  const transcribe = vi.fn<Client["dictation"]["transcribe"]>(
    options.transcribe ?? (async () => "Recognized speech"),
  );
  const synthesize = vi.fn<Client["speechOutput"]["synthesize"]>(
    options.synthesize ??
      (async (_request, consume) =>
        consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" })),
  );
  const release = vi.fn(async () => {});
  const setSpeed = vi.fn<Client["speechOutput"]["setSpeed"]>(async (speed) => {
    const settings = root.speechSettingsStore.settings;
    if (settings) root.speechSettingsStore.applySettings({ ...settings, speed });
  });
  const rootFixture = createRendererStoreFixture({
    snapshot: options.snapshot,
    microphone,
    speechPlayback: playback,
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: ["one", "two"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project" }),
    ),
    client: {
      dictation: {
        prepare: options.prepare ?? (async () => {}),
        listVoices: async () => ({ voices: [] }),
        prepareSpeaker: async () => ({ reused: false }),
        release,
        transcribeWords: async (input, settings) => ({ text: await transcribe(input, settings) }),
        detectSpeech: options.detectSpeech ?? detectFixtureSpeech,
        detectVoices: async (audio) => ({
          verdicts: [await detectFixtureSpeech(audio)],
          others: 0,
          undecided: false,
        }),
      },
      speechOutput: {
        synthesize,
        trace,
        setSpeed,
      },
      sessionChats: { prompt, abort },
      workspaces: {
        postProcessDictation: options.postProcess ?? (async (text) => text),
        ...options.speechEnd?.workspaces,
      },
    },
  });
  const { root } = rootFixture;
  root.speechSettingsStore.applySettings(speechOutputSettings());
  if (options.interruptions ?? !options.snapshot)
    root.speechInputSettingsStore.setInterruptions(true);
  if (options.speechEnd) root.settingsStore.applyApplicationState(1, options.speechEnd.state);
  const session = root.sessionRegistry.load("one", "/project");
  root.navigationStore.selectProjectSession("one");
  root.projectWorkbenchStore.showLoadedSession("one");
  let revision = 0;
  let parts: UiPart[] = [assistant("Historical answer", "complete", "history")];
  function publish(next: UiPart[], streaming = options.streaming ?? false) {
    parts = next;
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision: ++revision,
      snapshot: {
        sessionId: "one",
        sessionFile: "/project/session.jsonl",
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
  }
  publish(parts);
  const view = render(
    <StoreProvider store={root.dictationStore}>
      <Chat
        store={session.conversationSessionStore.chatStore}
        embedded
        composerFocusEnabled={false}
      />
      <ToastHost store={root.toastStore} />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  return {
    root,
    session,
    playback,
    microphone,
    stopCapture,
    prompt,
    abort,
    transcribe,
    synthesize,
    release,
    setSpeed,
    user,
    spoken: () => synthesize.mock.calls.map(([request]) => request.text),
    traced: () => trace.mock.calls.map(([event]) => event),
    replies: () =>
      trace.mock.calls.flatMap(([event]) =>
        event.step === "reply" ? [[event.outcome, event.reason]] : [],
      ),
    dropMicrophone: () => act(async () => dropMicrophone?.()),
    async enter() {
      await user.click(screen.getByRole("button", { name: "Enter voice mode" }));
      await waitFor(() => expect(root.conversationModeStore.phase).toBe("active"));
    },
    async frames(value: number, count: number) {
      await act(async () => {
        for (let i = 0; i < count; i++) onAudio?.(new Float32Array(1600).fill(value));
      });
    },
    async detectorFrames(value: number, count: number) {
      await act(async () => {
        for (let i = 0; i < count; i++) onAudio?.(new Float32Array(4096).fill(value));
      });
    },
    async say() {
      await this.frames(0.1, 4);
      await this.frames(0, 33);
      await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    },
    publish(next: UiPart[], streaming?: boolean) {
      act(() => publish(next, streaming));
    },
    [Symbol.dispose]() {
      view.unmount();
      rootFixture[Symbol.dispose]();
    },
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Project Session voice mode", () => {
  for (const [mode, minimum, length, cleaned] of [
    ["utility", 280, 279, false],
    ["utility", 280, 280, true],
    ["utility", 280, 281, true],
    ["utility", 0, 2, true],
    ["raw", 0, 281, false],
  ] as const) {
    it(`voice uses shared cleanup policy: ${mode}, minimum ${minimum}, length ${length}`, async () => {
      const cleanup = speechCleanupFixture(minimum);
      const raw = "x".repeat(length);
      using f = fixture({
        transcribe: async () => raw,
        postProcess: cleanup.postProcess,
        snapshot: {
          state: {},
          children: { dictationStore: { state: { textProcessingMode: mode }, children: {} } },
        },
      });
      await f.enter();
      await f.frames(0.1, 4);
      await f.frames(0, 33);
      await waitFor(() =>
        expect(f.prompt).toHaveBeenCalledWith(
          expect.objectContaining({ text: cleaned ? "Cleaned speech." : raw }),
          expect.any(Object),
        ),
      );
      expect(cleanup.complete).toHaveBeenCalledTimes(cleaned ? 1 : 0);
    });
  }

  it("uses revised recognition directly and waits for final words before auto-send", async () => {
    const result = deferred<string>();
    const postProcess = vi.fn<Client["workspaces"]["postProcessDictation"]>();
    using f = fixture({
      transcribe: async (input) =>
        input.final ? result.promise : "Is this a question that I should be asking?",
      postProcess,
    });
    await f.enter();
    await f.frames(0.1, 4);
    await f.frames(0, 33);
    expect(f.prompt).not.toHaveBeenCalled();
    await act(async () =>
      result.resolve("Is this a question that I should be asking? Please explain."),
    );
    await waitFor(() =>
      expect(f.prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          text: "Is this a question that I should be asking? Please explain.",
        }),
        expect.any(Object),
      ),
    );
    expect(postProcess).not.toHaveBeenCalled();
  });
  it("waits for light cleanup before automatically sending voice input", async () => {
    const result = deferred<string>();
    const postProcess = vi.fn<Client["workspaces"]["postProcessDictation"]>(() => result.promise);
    using f = fixture({
      transcribe: async () => "Um, hello. There.",
      postProcess,
      snapshot: {
        state: {},
        children: { dictationStore: { state: { textProcessingMode: "utility" }, children: {} } },
      },
    });
    await f.enter();
    await f.frames(0.1, 4);
    await f.frames(0, 33);
    await waitFor(() => expect(postProcess).toHaveBeenCalledOnce());
    expect(f.prompt).not.toHaveBeenCalled();
    expect(document.querySelector('[data-slot="provisional-text"]')?.textContent).toBe(
      "Um, hello. There.",
    );
    await act(async () => result.resolve("Hello there."));
    expect(document.querySelector('[data-slot="provisional-text"]')).toBeNull();
    await waitFor(() =>
      expect(f.prompt).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Hello there." }),
        expect.any(Object),
      ),
    );
  });

  it("retains manual edits made while voice cleanup is pending", async () => {
    const result = deferred<string>();
    const postProcess = vi.fn<Client["workspaces"]["postProcessDictation"]>(() => result.promise);
    using f = fixture({
      postProcess,
      snapshot: {
        state: {},
        children: { dictationStore: { state: { textProcessingMode: "utility" }, children: {} } },
      },
    });
    await f.enter();
    await f.frames(0.1, 4);
    await f.frames(0, 33);
    await waitFor(() => expect(postProcess).toHaveBeenCalledOnce());
    await f.user.type(screen.getByRole("combobox", { name: "Message" }), " edited");
    expect(document.querySelector('[data-slot="provisional-text"]')).toBeNull();
    await act(async () => result.resolve("Clean speech"));
    expect(screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" }).value).toBe(
      "Recognized speech edited",
    );
    expect(f.prompt).not.toHaveBeenCalled();
  });

  it("does not send an utterance that was completely retracted", async () => {
    using f = fixture({
      postProcess: async () => "",
      snapshot: {
        state: {},
        children: { dictationStore: { state: { textProcessingMode: "utility" }, children: {} } },
      },
    });
    await f.enter();
    await f.frames(0.1, 4);
    await f.frames(0, 33);
    await waitFor(() =>
      expect(screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" }).value).toBe(""),
    );
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it("enter offers a highlighted listening ear, toggles input mute and exits on the existing Chat", async () => {
    using f = fixture();
    await f.enter();
    const ear = screen.getByRole("button", { name: "Mute input", pressed: true });
    expect(ear.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    const listeningIcon = ear.querySelector("svg")?.innerHTML;
    await f.user.click(ear);
    const mutedEar = screen.getByRole("button", { name: "Unmute input", pressed: false });
    expect(mutedEar.querySelector("svg")?.innerHTML).not.toBe(listeningIcon);
    expect(f.root.conversationModeStore.muted).toBe(true);
    await f.user.click(mutedEar);
    expect(screen.getByRole("button", { name: "Mute input", pressed: true })).toBeDefined();
    expect(f.root.conversationModeStore.muted).toBe(false);
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    expect(screen.getByRole("button", { name: "Enter voice mode" })).toBeDefined();
  });
  it("missing dictation model, voice or microphone permission shows an actionable error and leaves text chat usable", async () => {
    for (const kind of ["model", "voice", "permission"] as const) {
      using f = fixture({
        prepare:
          kind === "model"
            ? async () => {
                throw new Error("Install Parakeet in Voice input settings");
              }
            : undefined,
        microphoneError:
          kind === "permission" ? new Error("Microphone permission denied") : undefined,
      });
      if (kind === "voice")
        f.root.speechSettingsStore.applySettings(speechOutputSettings(localSpeechState()));
      await f.user.click(screen.getByRole("button", { name: "Enter voice mode" }));
      const toast = await screen.findByRole("alert");
      expect(toast.textContent).toContain("Voice mode unavailable");
      expect(screen.getByRole("button", { name: "Open Voice & Dictation settings" })).toBeDefined();
      await f.user.type(screen.getByRole("combobox", { name: "Message" }), "Text works");
      expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(
        false,
      );
      expect(f.prompt).not.toHaveBeenCalled();
    }
  });
  it("clicking a speech-error toast opens Speech output settings and dismisses the notification", async () => {
    using f = fixture();
    act(() => f.root.speechSettingsStore.applySettings(speechOutputSettings(localSpeechState())));
    await f.user.click(screen.getByRole("button", { name: "Enter voice mode" }));
    const message = await screen.findByText(
      "Download Phonon in Settings → Voice & Dictation before entering voice mode.",
    );
    await f.user.click(message);
    expect(f.root.appShellStore.surface).toBe("settings");
    expect(f.root.settingsStore.activePage).toBe("voice");
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("speech-error toasts expire without requiring navigation or dismissal", async () => {
    const preparation = deferred<void>();
    using f = fixture({
      prepare: async () => {
        await preparation.promise;
        throw new Error("Speech preparation failed");
      },
    });
    await f.user.click(screen.getByRole("button", { name: "Enter voice mode" }));
    vi.useFakeTimers();
    await act(async () => preparation.resolve());
    expect(screen.getByRole("alert").textContent).toContain("Speech preparation failed");
    // The toast offers a settings action, so it gets the longer actionable reading interval.
    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.getByRole("alert")).toBeDefined();
    act(() => vi.advanceTimersByTime(12_000));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Enter voice mode" })).toBeDefined();
  });
  it("disabling speech hides its control, stops active audio and survives window restoration without losing voice configuration", async () => {
    using f = fixture();
    await f.enter();
    render(<SettingsSpeechSection speech={f.root.speechSettingsStore} />);
    await f.user.click(screen.getByRole("switch", { name: "Enable speech" }));
    expect(screen.getByRole("switch", { name: "Enable speech" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.queryByRole("button", { name: "Enter voice mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Exit voice mode" })).toBeNull();
    expect(f.stopCapture).toHaveBeenCalled();
    expect(f.playback.stop).toHaveBeenCalled();
    await waitFor(() => expect(f.release).toHaveBeenCalled());
    const saved = toSnapshot(f.root);
    cleanup();
    f[Symbol.dispose]();

    using restored = fixture({ snapshot: saved });
    render(<SettingsSpeechSection speech={restored.root.speechSettingsStore} />);
    expect(screen.getByRole("switch", { name: "Enable speech" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.queryByRole("button", { name: "Enter voice mode" })).toBeNull();
    expect(screen.getByRole("button", { name: "Voice" })).toBeDefined();
    await restored.user.click(screen.getByRole("switch", { name: "Enable speech" }));
    await restored.enter();
    expect(screen.getByRole("button", { name: "Mute input", pressed: true })).toBeDefined();
  });
  it("shows preparation in the speech icon until capture is ready, then replaces it with the listening ear", async () => {
    const preparation = deferred<void>();
    using f = fixture({ prepare: async () => preparation.promise });
    await f.user.click(screen.getByRole("button", { name: "Enter voice mode" }));
    const control = screen.getByRole("button", { name: "Preparing voice mode" });
    expect(control.getAttribute("aria-busy")).toBe("true");
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(control.querySelector('[role="status"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Exit voice mode" })).toBeDefined();
    expect(f.microphone.open).not.toHaveBeenCalled();
    await act(async () => preparation.resolve());
    const ear = screen.getByRole("button", { name: "Mute input", pressed: true });
    expect(ear.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(f.microphone.open).toHaveBeenCalledOnce();
  });
  it("disabling speech during preparation prevents late completion from restarting audio or reporting an error", async () => {
    const preparation = deferred<void>();
    using f = fixture({ prepare: async () => preparation.promise });
    await f.user.click(screen.getByRole("button", { name: "Enter voice mode" }));
    expect(
      screen.getByRole("button", { name: "Preparing voice mode" }).getAttribute("aria-busy"),
    ).toBe("true");
    render(<SettingsSpeechSection speech={f.root.speechSettingsStore} />);
    await f.user.click(screen.getByRole("switch", { name: "Enable speech" }));
    await act(async () => preparation.resolve());
    expect(screen.queryByRole("button", { name: "Mute input" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enter voice mode" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(f.microphone.open).not.toHaveBeenCalled();
    expect(f.playback.start).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalled();
  });
  it("a speech pause finalizes recognition and submits one nonempty voice-mode turn to the same session", async () => {
    using f = fixture();
    await f.enter();
    await f.say();
    expect(f.prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "one",
        text: "Recognized speech",
        responseMode: "voice",
        attachments: [],
      }),
      expect.any(Object),
    );
    expect(f.transcribe.mock.calls.filter(([input]) => input.final)).toHaveLength(1);
    await f.frames(0, 33);
    expect(f.prompt).toHaveBeenCalledTimes(1);
  });
  it("advanced voice thresholds reject ambiguous noise and reach detection without changing an active run", async () => {
    let probability = 0.7;
    const detect = vi.fn<Client["dictation"]["detectSpeech"]>(
      async (request) => probability >= (request.thresholds?.start ?? 0.6),
    );
    using f = fixture({ detectSpeech: detect });
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    await f.enter();
    const sensitivity = screen.getByRole("slider", { name: "Speech detection sensitivity" });
    fireEvent.change(sensitivity, { target: { value: "0.85" } });
    // Editing preferences cannot change the current capture underneath the user.
    await f.detectorFrames(0.1, 3);
    expect(detect.mock.calls.at(-1)?.[0].thresholds).toEqual({ start: 0.6, continuation: 0.4 });
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    await f.enter();
    const transcriptions = f.transcribe.mock.calls.length;
    await f.detectorFrames(0.8, 4);
    expect(f.transcribe).toHaveBeenCalledTimes(transcriptions);
    expect(detect.mock.calls.at(-1)?.[0].thresholds).toEqual({ start: 0.85, continuation: 0.4 });
    probability = 0.9;
    await f.detectorFrames(0.01, 3);
    expect(f.transcribe.mock.calls.length).toBeGreaterThan(transcriptions);
    expect(
      (screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value,
    ).toContain("Recognized speech");
  });
  it("advanced pause and countdown controls drive the actual auto-send boundary", async () => {
    using f = fixture();
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    fireEvent.change(screen.getByRole("slider", { name: "Pause before automatic send" }), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByRole("slider", { name: "Countdown display delay" }), {
      target: { value: "0.25" },
    });
    await f.enter();
    await f.detectorFrames(0.1, 3);
    await f.detectorFrames(0, 1);
    expect(screen.getByRole("button", { name: "Cancel automatic send" })).toBeDefined();
    await f.detectorFrames(0, 2);
    expect(f.prompt).not.toHaveBeenCalled();
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
  });
  it("a zero countdown delay still waits for a real pause and clears when speech resumes", async () => {
    using f = fixture();
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    fireEvent.change(screen.getByRole("slider", { name: "Countdown display delay" }), {
      target: { value: "0" },
    });
    await f.enter();
    await f.detectorFrames(0.1, 3);
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    await f.detectorFrames(0, 1);
    expect(screen.getByRole("button", { name: "Cancel automatic send" })).toBeDefined();
    await f.detectorFrames(0.1, 1);
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it("minimum speech and utterance limits preserve the onset but never auto-submit at the length cap", async () => {
    using f = fixture();
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    fireEvent.change(screen.getByRole("slider", { name: "Minimum speech duration" }), {
      target: { value: "1000" },
    });
    fireEvent.change(screen.getByRole("slider", { name: "Audio lookback" }), {
      target: { value: "0" },
    });
    fireEvent.change(screen.getByRole("slider", { name: "Maximum utterance length" }), {
      target: { value: "5" },
    });
    await f.enter();
    await f.detectorFrames(0.1, 3);
    expect(f.transcribe).not.toHaveBeenCalled();
    await f.detectorFrames(0.1, 1);
    expect(Buffer.from(f.transcribe.mock.calls[0]![0].pcm, "base64").length / 4).toBe(4 * 4096);
    await f.detectorFrames(0.1, 20);
    expect(f.transcribe.mock.calls.some(([request]) => request.final)).toBe(true);
    expect(f.prompt).not.toHaveBeenCalled();
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "Recognized speech",
    );
  });
  it("advanced interruption word count and short-command switch control real barge-in", async () => {
    let text = "Stop!";
    using f = fixture({ drain: untilAborted, transcribe: async () => text });
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    fireEvent.change(screen.getByRole("slider", { name: "Words required to interrupt" }), {
      target: { value: "6" },
    });
    await f.user.click(screen.getByRole("switch", { name: "Allow short interruption commands" }));
    await f.enter();
    f.publish([consumed(), assistant("First answer. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalled());
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    await f.detectorFrames(0.1, 3);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    text = "Actually change that approach";
    await f.detectorFrames(0.1, 3);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    text = "Actually please change that entire approach";
    await f.detectorFrames(0.1, 3);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops + 1);
    expect(f.abort).not.toHaveBeenCalled();
  });
  it("advanced interruption window expires a late recognized request without cancelling playback", async () => {
    const result = deferred<string>();
    using f = fixture({ drain: untilAborted, transcribe: async () => result.promise });
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    fireEvent.change(screen.getByRole("slider", { name: "Interruption recognition window" }), {
      target: { value: "1000" },
    });
    await f.enter();
    f.publish([consumed(), assistant("Still speaking. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalled());
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    await settleTranscriptFrames();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await f.detectorFrames(0.1, 3);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => result.resolve("Actually change that approach"));
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    expect(f.prompt).not.toHaveBeenCalled();
    // The transcript list settles its row order shortly after updates (<1s).
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
  it("hides the other interruption settings while speech can't interrupt, and keeps their values", async () => {
    using f = fixture();
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    fireEvent.change(screen.getByRole("slider", { name: "Words required to interrupt" }), {
      target: { value: "6" },
    });
    const toggle = screen.getByRole("switch", { name: "Let speech interrupt answers" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await f.user.click(toggle);
    expect(screen.queryByRole("slider", { name: "Words required to interrupt" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Interruption recognition window" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Allow short interruption commands" })).toBeNull();
    const saved = toSnapshot(f.root);
    cleanup();
    f[Symbol.dispose]();
    using restored = fixture({ snapshot: saved });
    expect(restored.root.speechInputSettingsStore.values.interruptions).toBe(false);
    render(<SettingsSpeechInputSection store={restored.root.speechInputSettingsStore} />);
    await restored.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    await restored.user.click(screen.getByRole("switch", { name: "Let speech interrupt answers" }));
    expect(
      (screen.getByRole("slider", { name: "Words required to interrupt" }) as HTMLInputElement)
        .value,
    ).toBe("6");
  });
  it.each([
    { name: "never chosen, so it was saved as the old default", choose: undefined, now: false },
    { name: "switched on", choose: true, now: true },
    { name: "switched off", choose: false, now: false },
  ])("lets speech interrupt only after a choice: $name", ({ choose, now }) => {
    const saved = (() => {
      using f = fixture({ interruptions: false });
      const settings = f.root.speechInputSettingsStore;
      if (choose !== undefined) settings.setInterruptions(choose);
      // Another setting was changed, which saves all of them.
      settings.setNumber("sendPauseSeconds", 2);
      if (choose === undefined)
        act(() => {
          settings.preferences = { ...settings.preferences, interruptions: true };
        });
      return toSnapshot(f.root);
    })();
    using restored = fixture({ snapshot: saved });
    const settings = restored.root.speechInputSettingsStore;
    expect(settings.values).toMatchObject({ interruptions: now, sendPauseSeconds: 2 });
    settings.setInterruptions(true);
    expect(settings.values.interruptions).toBe(true);
    settings.reset();
    expect(settings.values.interruptions).toBe(false);
  });
  it("advanced settings persist, constrain coupled dials and reset without persisting live audio state", async () => {
    using f = fixture();
    render(<SettingsSpeechInputSection store={f.root.speechInputSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    expect(screen.getAllByRole("slider")).toHaveLength(9);
    fireEvent.change(screen.getByRole("slider", { name: "Speech detection sensitivity" }), {
      target: { value: "0.3" },
    });
    expect(
      (screen.getByRole("slider", { name: "Speech continuation threshold" }) as HTMLInputElement)
        .value,
    ).toBe("0.3");
    fireEvent.change(screen.getByRole("slider", { name: "Pause before automatic send" }), {
      target: { value: "1" },
    });
    expect(
      (screen.getByRole("slider", { name: "Countdown display delay" }) as HTMLInputElement).value,
    ).toBe("0.75");
    await f.user.click(screen.getByRole("switch", { name: "Allow short interruption commands" }));
    await f.enter();
    const saved = toSnapshot(f.root);
    cleanup();
    f[Symbol.dispose]();
    using restored = fixture({ snapshot: saved });
    render(<SettingsSpeechInputSection store={restored.root.speechInputSettingsStore} />);
    await restored.user.click(screen.getByRole("button", { name: "Advanced speech input" }));
    expect(
      (screen.getByRole("slider", { name: "Speech detection sensitivity" }) as HTMLInputElement)
        .value,
    ).toBe("0.3");
    expect(
      screen
        .getByRole("switch", { name: "Allow short interruption commands" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByRole("button", { name: "Enter voice mode" })).toBeDefined();
    await restored.user.click(screen.getByRole("button", { name: "Reset speech input settings" }));
    expect(
      (screen.getByRole("slider", { name: "Speech detection sensitivity" }) as HTMLInputElement)
        .value,
    ).toBe("0.6");
    expect(
      (screen.getByRole("slider", { name: "Pause before automatic send" }) as HTMLInputElement)
        .value,
    ).toBe("3");
    const interruptions = screen.getByRole("switch", { name: "Let speech interrupt answers" });
    expect(interruptions.getAttribute("aria-checked")).toBe("false");
    await restored.user.click(interruptions);
    expect(
      screen
        .getByRole("switch", { name: "Allow short interruption commands" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
  it("uses detected quiet time for the one-second countdown delay and three-second send boundary", async () => {
    using f = fixture({ transcribe: async () => "First part and second part" });
    await f.enter();
    await f.detectorFrames(0.1, 2);
    await f.detectorFrames(0, 3); // 768 ms: not yet visible.
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mute input" }).querySelector("circle")).toBeNull();
    await f.detectorFrames(0, 1); // 1024 ms: first frame past the delay.
    expect(
      Number(
        screen
          .getByRole("button", { name: "Cancel automatic send" })
          .querySelector("circle")
          ?.getAttribute("stroke-dashoffset"),
      ),
    ).toBeCloseTo(0.988);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.transcribe.mock.calls.some(([request]) => request.final)).toBe(false);
    await f.detectorFrames(0.1, 2);
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    await f.detectorFrames(0, 3);
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    await f.detectorFrames(0, 5); // 2048 ms.
    expect(
      Number(
        screen
          .getByRole("button", { name: "Cancel automatic send" })
          .querySelector("circle")
          ?.getAttribute("stroke-dashoffset"),
      ),
    ).toBeCloseTo(0.476);
    await f.detectorFrames(0, 3); // 2816 ms: must not submit early.
    expect(f.prompt).not.toHaveBeenCalled();
    await f.detectorFrames(0, 1); // 3072 ms: first frame crossing three seconds.
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
    expect(f.prompt.mock.calls[0]![0].text).toBe("First part and second part");
    expect(new Set(f.transcribe.mock.calls.map(([request]) => request.utteranceId)).size).toBe(1);
    expect(f.transcribe.mock.calls.filter(([request]) => request.final)).toHaveLength(1);
    await f.detectorFrames(0, 12);
    expect(f.prompt).toHaveBeenCalledTimes(1);
  });
  it.each(["", "Typed draft"])(
    "empty noise recognition never starts a countdown or sends the existing draft '%s'",
    async (prefix) => {
      let text = "";
      using f = fixture({ transcribe: async () => text });
      await f.enter();
      const composer = screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
      if (prefix) await f.user.type(composer, prefix);
      await f.detectorFrames(0.1, 3);
      await f.detectorFrames(0, 8);
      expect(f.transcribe).toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
      expect(composer.value).toBe(prefix);
      await f.detectorFrames(0, 4);
      expect(f.prompt).not.toHaveBeenCalled();
      expect(composer.value).toBe(prefix);
      // Do not blacklist short answers: genuinely recognized 'yeah' remains valid.
      text = "yeah";
      await f.detectorFrames(0.1, 3);
      await f.detectorFrames(0, 8);
      expect(screen.getByRole("button", { name: "Cancel automatic send" })).toBeDefined();
      await f.detectorFrames(0, 4);
      await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
      expect(f.prompt.mock.calls[0]?.[0].text).toBe(prefix ? `${prefix} yeah` : "yeah");
    },
  );
  it("starts showing the pause countdown when delayed recognition supplies text, not before", async () => {
    const result = deferred<string>();
    using f = fixture({ transcribe: async () => result.promise });
    await f.enter();
    await f.detectorFrames(0.1, 3);
    await f.detectorFrames(0, 8);
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    await act(async () => result.resolve("Actual words"));
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "Actual words",
    );
    expect(screen.getByRole("button", { name: "Cancel automatic send" })).toBeDefined();
    expect(f.prompt).not.toHaveBeenCalled();
    await f.detectorFrames(0, 4);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
  });
  it("withdrawn recognition clears a provisional yeah and the countdown without deleting typed text", async () => {
    let text = "yeah";
    using f = fixture({ transcribe: async () => text });
    await f.enter();
    const composer = screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
    await f.user.type(composer, "Typed prefix");
    await f.detectorFrames(0.1, 3);
    await f.detectorFrames(0, 8);
    expect(composer.value).toBe("Typed prefix yeah");
    expect(screen.getByRole("button", { name: "Cancel automatic send" })).toBeDefined();
    text = "";
    await f.detectorFrames(0, 1);
    expect(composer.value).toBe("Typed prefix");
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    await f.detectorFrames(0, 3);
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it("live transcription replaces partial words in the composer; cancelling retains them and resumed speech rearms the countdown", async () => {
    let text = "First";
    using f = fixture({ transcribe: async () => text });
    await f.enter();
    await f.frames(0.1, 8);
    const input = screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
    expect(input.value).toBe("First");
    text = "First thought";
    await f.frames(0.1, 8);
    expect(input.value).toBe("First thought");
    await f.frames(0, 20);
    const cancel = screen.getByRole("button", { name: "Cancel automatic send" });
    expect(Number(cancel.querySelector("circle")?.getAttribute("stroke-dashoffset"))).toBeCloseTo(
      0.5,
      1,
    );
    expect(f.prompt).not.toHaveBeenCalled();
    await f.user.click(cancel);
    await f.frames(0, 33);
    expect(input.value).toBe("First thought");
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.stopCapture).not.toHaveBeenCalled();
    text = "and more";
    await f.frames(0.1, 8);
    expect(input.value).toBe("First thought and more");
    await f.frames(0, 29);
    expect(screen.getByRole("button", { name: "Cancel automatic send" })).toBeDefined();
    expect(f.prompt).not.toHaveBeenCalled();
    await f.frames(0, 4); // Deliver the detector frame crossing the send boundary.
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
    expect(f.prompt.mock.calls[0]?.[0].text).toBe("First thought and more");
    expect(input.value).toBe("");
  });
  it("cancelling while final recognition is pending retains the corrected draft without sending", async () => {
    const final = deferred<string>();
    using f = fixture({ transcribe: async (request) => (request.final ? final.promise : "First") });
    await f.enter();
    await f.frames(0.1, 8);
    await f.frames(0, 33);
    const cancel = screen.getByRole("button", { name: "Cancel automatic send" });
    expect(cancel.querySelector("circle")?.getAttribute("stroke-dashoffset")).toBe("0");
    await f.user.click(cancel);
    await act(async () => final.resolve("First thought"));
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "First thought",
    );
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it("manual edits seal a voice insertion rather than being overwritten or automatically sent", async () => {
    using f = fixture();
    await f.enter();
    await f.frames(0.1, 8);
    const input = screen.getByRole("combobox", { name: "Message" });
    await f.user.clear(input);
    await f.user.type(input, "My correction");
    await f.frames(0, 33);
    expect((input as HTMLTextAreaElement).value).toBe("My correction");
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it("silence, brief noise and empty recognition do not submit or interrupt the assistant", async () => {
    using f = fixture({ transcribe: async () => "" });
    await f.enter();
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    await f.frames(0, 33);
    await f.frames(0.1, 1);
    await f.frames(0, 10);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    expect(f.transcribe).not.toHaveBeenCalled();
    await f.frames(0.1, 4);
    await f.frames(0, 33);
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it.each([
    { betweenSentences: false, text: "" },
    { betweenSentences: true, text: "" },
    { betweenSentences: false, text: "all right" },
    { betweenSentences: true, text: "all right" },
  ])(
    "quiet onset preserves speech eligibility (between sentences: $betweenSentences, recognized: '$text')",
    async ({ betweenSentences, text }) => {
      using f = fixture({ streaming: true, transcribe: async () => text });
      await f.enter();
      f.publish([consumed()]);
      if (betweenSentences) {
        f.publish([consumed(), assistant("First sentence. ")]);
        await waitFor(() => expect(f.root.conversationModeStore.speaking).toBe(false));
        expect(f.synthesize).toHaveBeenCalledTimes(1);
      }
      const stops = vi.mocked(f.playback.stop).mock.calls.length;
      await f.frames(0.1, 8);
      await f.frames(0, 33);
      expect(f.transcribe).toHaveBeenCalled();
      expect(f.prompt).toHaveBeenCalledTimes(text ? 1 : 0);
      expect(f.playback.stop).toHaveBeenCalledTimes(stops);
      // A queued follow-up is not consumed yet; the original reply must still
      // speak without relying on a new user projection to restore eligibility.
      f.publish([
        consumed(),
        assistant(betweenSentences ? "First sentence. Still answering. " : "Still answering. "),
      ]);
      await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(betweenSentences ? 2 : 1));
      expect(f.synthesize.mock.calls.at(-1)?.[0].text).toBe("Still answering.");
      expect(f.abort).not.toHaveBeenCalled();
      expect(f.microphone.open).toHaveBeenCalledTimes(1);
    },
  );
  it("retains detector-frame preroll including the speech onset before recognition", async () => {
    using f = fixture();
    await f.enter();
    await f.detectorFrames(0, 4);
    await f.detectorFrames(0.03, 2);
    await waitFor(() => expect(f.transcribe).toHaveBeenCalledTimes(1));
    const pcm = Buffer.from(f.transcribe.mock.calls[0]![0].pcm, "base64");
    const samples = Array.from({ length: pcm.byteLength / 4 }, (_, index) =>
      pcm.readFloatLE(index * 4),
    );
    expect(samples).toHaveLength(12_288);
    expect(samples.slice(0, 4096).every((value) => value === 0)).toBe(true);
    expect(samples.slice(4096).every((value) => value === Math.fround(0.03))).toBe(true);
    await f.detectorFrames(0, 12);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
  });
  it.each([
    { name: "quieter speech", frames: [[0.02, 8]] },
    {
      name: "syllable gaps",
      frames: [
        [0.1, 2],
        [0, 1],
        [0.1, 2],
        [0, 1],
        [0.1, 2],
      ],
    },
  ] as const)(
    "accepts a follow-up with $name after output finishes without restarting capture",
    async ({ frames }) => {
      using f = fixture();
      await f.enter();
      const releases = f.release.mock.calls.length;
      await f.say();
      f.publish([consumed(), assistant("First answer. ")]);
      await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(f.root.conversationModeStore.speaking).toBe(false));
      for (const [value, count] of frames) await f.frames(value, count);
      await f.frames(0, 33);
      await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(2));
      expect(f.microphone.open).toHaveBeenCalledTimes(1);
      const finalCalls = f.transcribe.mock.calls.filter(([request]) => request.final);
      expect(finalCalls).toHaveLength(2);
      expect(finalCalls[0]![0].utteranceId).not.toBe(finalCalls[1]![0].utteranceId);
      expect(f.release).toHaveBeenCalledTimes(releases);
      expect(f.abort).not.toHaveBeenCalled();
    },
  );
  it("uses speech classification rather than loudness for onset and the send countdown", async () => {
    let speech = false;
    using f = fixture({ detectSpeech: async () => speech });
    await f.enter();
    await f.detectorFrames(0.8, 15); // Loud noise is not speech.
    expect(f.transcribe).not.toHaveBeenCalled();
    expect(f.prompt).not.toHaveBeenCalled();
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "",
    );
    speech = true;
    await f.detectorFrames(0.001, 3); // Quiet speech is below both old volume cutoffs.
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "Recognized speech",
    );
    speech = false;
    await f.detectorFrames(0.8, 11); // Background noise must not reset quiet time.
    expect(f.prompt).not.toHaveBeenCalled();
    await f.detectorFrames(0.8, 1);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
  });
  it("rejects loud noise during output but accepts classified quiet speech as an explicit interruption", async () => {
    let speech: boolean | undefined;
    using f = fixture({
      detectSpeech: async (request) => speech ?? detectFixtureSpeech(request),
      transcribe: async () => "Stop!",
      drain: untilAborted,
    });
    await f.enter();
    await f.say();
    f.publish([consumed(), assistant("Still explaining the implementation. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    speech = false;
    await f.detectorFrames(0.8, 5);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    speech = true;
    await f.detectorFrames(0.001, 3);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops + 1);
    speech = false;
    await f.detectorFrames(0.8, 12);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(2));
  });
  it("discards a late detection result after mute and uses a fresh capture when unmuted", async () => {
    const gate = deferred<boolean>();
    const detection = vi
      .fn<Client["dictation"]["detectSpeech"]>()
      .mockImplementationOnce(async () => gate.promise)
      .mockImplementation(detectFixtureSpeech);
    using f = fixture({ detectSpeech: detection });
    await f.enter();
    await f.detectorFrames(0.1, 3);
    expect(detection).toHaveBeenCalledTimes(1);
    await f.user.click(screen.getByRole("button", { name: "Mute input" }));
    await act(async () => gate.resolve(true));
    expect(f.transcribe).not.toHaveBeenCalled();
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "",
    );
    await f.user.click(screen.getByRole("button", { name: "Unmute input" }));
    await f.detectorFrames(0.1, 3);
    expect(detection.mock.calls.at(-1)?.[0].captureId).not.toBe(
      detection.mock.calls[0]?.[0].captureId,
    );
    expect((screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
      "Recognized speech",
    );
  });
  it("speech composes with the typed draft, attachments and annotations through the normal composer", async () => {
    using f = fixture();
    const draft = f.session.conversationSessionStore.composerStore.draftStore;
    draft.setText("Typed draft");
    draft.restore("Typed draft", [{ kind: "file", name: "notes", path: "/notes" }]);
    draft.annotationDraft.add({
      messageId: "answer",
      selectedText: "a",
      startOffset: 0,
      endOffset: 1,
      contextBefore: "",
      contextAfter: "",
      comment: "Keep annotation",
    });
    const files = draft.visibleAttachments;
    await f.enter();
    await f.say();
    expect(f.prompt.mock.calls[0]?.[0].text).toContain("Typed draft Recognized speech");
    expect(f.prompt.mock.calls[0]?.[0].attachments).toEqual([
      ...files,
      expect.objectContaining({
        kind: "annotation",
        annotations: [expect.objectContaining({ comment: "Keep annotation" })],
      }),
    ]);
    expect(draft.text).toBe("");
  });
  it("a busy agent retains its tools and receives spoken input through its existing follow-up queue", async () => {
    using f = fixture({ streaming: true });
    await f.enter();
    await f.say();
    expect(f.prompt).toHaveBeenCalledTimes(1);
    expect(f.abort).not.toHaveBeenCalled();
    expect(f.session.model.streaming).toBe(true);
  });
  it("typed turns submitted during voice mode carry voice response style; exiting restores text style", async () => {
    using f = fixture();
    await f.enter();
    await f.user.type(screen.getByRole("combobox", { name: "Message" }), "Typed voice");
    await f.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
    expect(f.prompt.mock.calls[0]?.[0].responseMode).toBe("voice");
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    await f.user.type(screen.getByRole("combobox", { name: "Message" }), "Typed text");
    await f.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(2));
    expect(f.prompt.mock.calls[1]?.[0].responseMode).toBe("text");
  });
  it("ends speech at an adjacent display slot even as its prefix streams across slots", async () => {
    using f = fixture();
    await f.enter();
    const timestamp = Date.now();
    const marker = "[[cake:display]]";
    const publish = (slots: string[], settled = false) =>
      f.publish([
        consumed(),
        ...partsFromMessage(
          {
            role: "assistant",
            timestamp,
            content: slots.map((text) => ({ type: "text", text })),
          },
          settled ? "saved" : "live",
          !settled,
          settled ? "saved" : undefined,
        ),
      ]);
    const answer = "[[cake:answer]] Summary.";
    for (let split = 1; split <= marker.length; split++) {
      publish([answer, marker.slice(0, split)]);
      expect(document.body.textContent).not.toContain("[[cake:");
    }
    publish([
      answer,
      marker.slice(0, 5),
      marker.slice(5) + " Private details. More private prose. ",
    ]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalled());
    expect(f.synthesize.mock.calls.map(([input]) => input.text)).toEqual(["Summary."]);
    publish([answer, marker + " Private details. More private prose."], true);
    await act(async () => {});
    expect(document.body.textContent).toContain("Private details.");
    expect(document.body.textContent).not.toContain("[[cake:");
    expect(f.synthesize.mock.calls.map(([input]) => input.text)).toEqual(["Summary."]);
  });
  it.each(["streamed", "settled"])(
    "never synthesizes inline display details after ordinary prose (%s)",
    async (schedule) => {
      using f = fixture();
      await f.enter();
      const base = Date.now();
      const marker = "[[cake:display]]";
      const parts: UiPart[] = [consumed()];
      const spoken: string[] = [];
      const answer = (n: number, slots: string[], live: boolean) =>
        partsFromMessage(
          {
            role: "assistant",
            timestamp: base + n,
            content: slots.map((text) => ({ type: "text", text })),
          },
          live ? "live" : "saved-" + n,
          live,
          live ? undefined : String(n),
        );
      for (let n = 0; n <= marker.length + 1; n++) {
        const prefix = "Plain prose " + n + ". ";
        const start = prefix + marker.slice(0, n);
        const end = marker.slice(n) + " Private details. Other secrets. ";
        if (schedule === "streamed") {
          f.publish([...parts, ...answer(n, [start], true)]);
          f.publish([
            ...parts,
            ...answer(n, n > marker.length ? [start + end] : [start, end], true),
          ]);
        }
        parts.push(...answer(n, n > marker.length ? [start + end] : [start, end], false));
        spoken.push(prefix.trim());
        f.publish(parts);
      }
      parts.push(
        ...answer(
          100,
          ["First line.\nUse `[[cake:display]]` here. [[cake:display]] Private details."],
          false,
        ),
      );
      f.publish(parts);
      spoken.push("First line.", "Use here.");
      await waitFor(() => expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(spoken));
      expect(document.body.textContent).toContain("Private details.");
      expect(document.body.textContent).toContain("[[cake:display]]");
    },
  );
  it.each(["streamed", "settled"])(
    "carries display and code boundaries through reasoning, tools and slot changes (%s)",
    async (schedule) => {
      using f = fixture();
      await f.enter();
      const base = Date.now();
      const expected: string[] = [];
      const text = (text: string) => ({ type: "text", text });
      const reasoning = { type: "thinking", thinking: "Thinking silently" };
      const tool = { type: "toolCall", id: "check", name: "read", arguments: {} };
      const run = (slots: object[], sentence: string) => {
        const timestamp = base + expected.length;
        const publish = (count: number, live: boolean) =>
          f.publish([
            consumed(),
            ...partsFromMessage(
              {
                role: "assistant",
                timestamp,
                content: slots.slice(0, count),
              },
              live ? "stream" : "done",
              live,
              live ? undefined : "entry-" + timestamp,
            ),
          ]);
        if (schedule === "streamed") {
          for (let i = 1; i <= slots.length; i++) publish(i, true);
        }
        publish(slots.length, false);
        expected.push(sentence);
      };
      const marker = "[[cake:display]]";
      for (let i = 0; i <= marker.length; i++) {
        const sentence = "Plain prose " + i + ".";
        run(
          [
            text(sentence + " " + marker.slice(0, i)),
            reasoning,
            text(marker.slice(i) + " Private details. More private prose. "),
          ],
          sentence,
        );
      }
      run(
        [
          text("Multiple gaps. [["),
          tool,
          text("ca"),
          reasoning,
          text("ke:display]] Private details. "),
        ],
        "Multiple gaps.",
      );
      for (const fence of ["```", "~~~"]) {
        for (const gap of [[], [reasoning]]) {
          const sentence = "Safe example " + expected.length + ".";
          run(
            [
              text(sentence + "\n" + fence + "md\n"),
              ...gap,
              text("Secret code. [[cake:display]] literal.\n"),
              text(fence + "\n"),
              text(marker + " Private details. "),
            ],
            sentence,
          );
          const separate = "Separate slots " + expected.length + ".";
          run(
            [
              text(separate),
              text(fence),
              ...gap,
              text("Secret code. " + marker + " literal."),
              text(fence),
              text(marker + " Private details. "),
            ],
            separate,
          );
          const second = "Another example " + expected.length + ".";
          run(
            [
              text(second + "\n"),
              text(fence + "\n"),
              ...gap,
              text("Secret code. "),
              text(marker + " literal.\n" + fence + "\n" + marker + " Private details. "),
            ],
            second,
          );
        }
      }
      await waitFor(() =>
        expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected),
      );
      expect(document.body.textContent).toContain("Private details.");
      expect(document.body.textContent).toContain("Secret code.");
      expect(document.body.textContent).toContain(marker + " literal.");
    },
  );
  it.each(["streamed", "settled"])(
    "keeps surrounding prose once across literal fence and inline control splits (%s)",
    async (schedule) => {
      using f = fixture();
      await f.enter();
      const base = Date.now();
      const expected: string[] = [];
      const marker = "[[cake:display]]";
      let n = 0;
      const run = (slots: string[], speech: string[]) => {
        const timestamp = base + n++;
        const publish = (count: number, live: boolean) =>
          f.publish([
            consumed(),
            ...partsFromMessage(
              {
                role: "assistant",
                timestamp,
                content: slots.slice(0, count).map((text) => ({ type: "text", text })),
              },
              live ? "live" : "saved",
              live,
              live ? undefined : "saved-" + n,
            ),
          ]);
        if (schedule === "streamed") {
          for (let i = 1; i <= slots.length; i++) publish(i, true);
        }
        publish(slots.length, false);
        expected.push(...speech);
      };
      for (const fence of ["```", "~~~"]) {
        for (let split = 0; split <= fence.length; split++) {
          const before = "Before " + n + ".";
          const after = "After " + n + ".";
          run(
            [
              before + "\n" + fence + "ts\nconst literal = '",
              fence.slice(0, split),
              fence.slice(split),
              "';\nSecret code. " + marker + " literal.\n" + fence.slice(0, split),
              fence.slice(split) + "\n" + after + " ",
              marker + " Private details.",
            ],
            [before, after],
          );
        }
      }
      const example = "Use `" + marker + "` here. ";
      run(["Hello. ", "Do not deploy. ", example], ["Hello.", "Do not deploy.", "Use here."]);
      await waitFor(() =>
        expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected),
      );
      for (let split = 0; split <= marker.length; split++) {
        const prefix = "Update " + split + ".";
        run(
          [
            prefix + " ",
            "Do not deploy. ",
            "Use `" + marker.slice(0, split),
            marker.slice(split) + "` here. ",
            "Continue. " + marker + " Private details.",
          ],
          [prefix, "Do not deploy.", "Use here.", "Continue."],
        );
        if (split === 8)
          await waitFor(() =>
            expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected),
          );
      }
      await waitFor(() =>
        expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected),
      );
      expect(document.body.textContent).toContain(marker);
      expect(document.body.textContent).toContain("Private details.");
    },
  );
  it.each(["streamed", "settled"])(
    "keeps real line boundaries after fenced examples, including standalone newline slots (%s)",
    async (schedule) => {
      using f = fixture();
      await f.enter();
      const expected: string[] = [];
      const base = Date.now();
      for (const fence of ["```", "~~~"]) {
        for (const gap of [
          [{ type: "text", text: "\n" }],
          [{ type: "thinking", thinking: "Pause." }],
        ]) {
          const timestamp = base + expected.length;
          const slots = [
            { type: "text", text: "Start.\n" + fence + "ts\nPrivate sentinel.\n" + fence },
            ...gap,
            { type: "text", text: "Resume. " },
          ];
          const publish = (count: number, live: boolean) =>
            f.publish([
              consumed(),
              ...partsFromMessage(
                {
                  role: "assistant",
                  timestamp,
                  content: slots.slice(0, count),
                },
                "reply",
                live,
                live ? undefined : String(timestamp),
              ),
            ]);
          if (schedule === "streamed") for (let i = 1; i <= slots.length; i++) publish(i, true);
          publish(slots.length, false);
          expected.push("Start.", "Resume.");
        }
      }
      await waitFor(() =>
        expect(f.synthesize.mock.calls.map(([req]) => req.text)).toEqual(expected),
      );
    },
  );
  it("reports the partially played acknowledgement, not a later answer already synthesized ahead", async () => {
    const buffers: ((duration: number, gap: number) => void)[] = [];
    using f = fixture({
      drain: untilAborted,
      enqueue: async (_audio, _signal, ended) => {
        if (ended) buffers.push(ended);
      },
      mark: () => {},
    });
    await f.enter();
    const ack = { ...assistant("I'll check.", "complete"), voiceLine: "ack" as const };
    f.publish([consumed(), ack]);
    await waitFor(() => expect(buffers).toHaveLength(1));
    buffers[0]?.(80, 0);
    f.publish([
      consumed(),
      ack,
      {
        ...assistant("It's ready.", "complete", "next"),
        renderKey: "later",
        voiceLine: "answer",
      },
    ]);
    await waitFor(() => expect(buffers).toHaveLength(2));
    act(() => f.root.conversationModeStore.interrupt());
    buffers[1]?.(80, 0);
    await act(async () => {
      await f.session.conversationSessionStore.chatStore.submit("Continue");
    });
    expect(f.prompt.mock.calls[0]?.[0].responseMode).toEqual({
      mode: "voice",
      playback: { status: "interrupted", kind: "ack", phrases: 0, partial: true },
    });
    expect(f.abort).not.toHaveBeenCalled();
  });
  it("settles a display-only reply without claiming playback or pending work", async () => {
    using f = fixture();
    await f.enter();
    for (const status of ["streaming", "complete"] as const)
      f.publish([consumed(), { ...assistant("Only in chat.", status), voiceLine: "display" }]);
    await act(async () => {
      await f.session.conversationSessionStore.chatStore.submit("Next");
    });
    expect(f.synthesize).not.toHaveBeenCalled();
    expect(f.prompt.mock.calls[0]?.[0].responseMode).toMatchObject({
      playback: { status: "unknown", phrases: 0, partial: false },
    });
  });
  it("plays a split answer before display details, renders both without controls and reports only actually completed phrases", async () => {
    const marks: (() => void)[] = [];
    const buffers: ((duration: number, gap: number) => void)[] = [];
    using f = fixture({
      drain: untilAborted,
      mark: (callback) => marks.push(callback),
      enqueue: async (_audio, _signal, ended) => {
        if (ended) buffers.push(ended);
      },
    });
    f.root.speechInputSettingsStore.setDictationSendPhrase("Private dictation command");
    await f.enter();
    await f.say();
    const timestamp = Date.now();
    const publish = (text: string, finished = false) =>
      f.publish([
        consumed(),
        ...partsFromMessage(
          {
            role: "assistant",
            timestamp,
            content: [
              { type: "text", text: "<cake-todo>{}</cake-todo>[[ca" },
              { type: "text", text },
            ],
          },
          finished ? "saved" : "live",
          !finished,
          finished ? "original" : undefined,
        ),
      ]);
    publish("ke:ans");
    expect(document.body.textContent).not.toContain("[[ca");
    publish("ke:answer]] First sentence. Second sentence. ");
    await waitFor(() => expect(marks).toHaveLength(2));
    publish(
      "ke:answer]] First sentence. Second sentence. \n\n**Visual evidence.**\n\n\`\`\`ts\nsecret()\n\`\`\`",
      true,
    );
    await screen.findByText("Visual evidence.");
    expect(document.body.textContent).toContain("First sentence.");
    expect(document.body.textContent).not.toMatch(/\[\[cake|cake-todo/);
    expect(f.synthesize.mock.calls.map(([input]) => input.text)).toEqual([
      "First sentence.",
      "Second sentence.",
    ]);
    buffers[0]?.(80, 0);
    marks[0]?.();
    buffers[1]?.(80, 24);
    act(() => f.root.conversationModeStore.interrupt());
    marks[1]?.();
    await act(async () => {
      await f.session.conversationSessionStore.chatStore.submit("Continue");
    });
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(2));
    expect(f.prompt.mock.calls[1]?.[0].responseMode).toEqual({
      mode: "voice",
      playback: { status: "interrupted", kind: "answer", phrases: 1, partial: true },
    });
    expect(f.abort).not.toHaveBeenCalled();
    const report = voiceDiagnosticReport();
    expect(report).not.toMatch(
      /First sentence|Second sentence|Visual evidence|Recognized speech|10000000-|original|secret\(|"pcm"/,
    );
    expect(report).not.toMatch(
      /dictationVoiceIds|dictationDiscardFilters|dictationSendPhrase|Private dictation command|000000000777/,
    );
    const { turns } = JSON.parse(report);
    expect(turns.at(-2)).toMatchObject({
      offsetsMs: {
        vadLastSpeechProxy: expect.any(Number),
        finalRecognitionStart: expect.any(Number),
        finalRecognitionEnd: expect.any(Number),
        submit: expect.any(Number),
        accepted: expect.any(Number),
        firstAssistantText: expect.any(Number),
        interrupted: expect.any(Number),
      },
      submitToProjectionProxyMs: expect.any(Number),
      vadEndToFirstBufferEndProxyMs: expect.any(Number),
      renderedMs: 160,
      audioClockGapsMs: 24,
      outputOffsetsMs: {
        answer: {
          firstPhrase: expect.any(Number),
          firstSynthesis: expect.any(Number),
          firstAudio: expect.any(Number),
          firstBufferEnded: expect.any(Number),
        },
      },
    });
  });
  it("distinguishes completed playback from pending work without repeating a previous observation", async () => {
    using f = fixture();
    await f.enter();
    f.publish([consumed(), assistant("One answer.", "complete")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalled());
    const submit = async () =>
      act(async () => {
        const chat = f.session.conversationSessionStore.chatStore;
        chat.setDraft("Next");
        await chat.submit();
      });
    await submit();
    expect(f.prompt.mock.calls[0]?.[0].responseMode).toMatchObject({
      playback: { status: "completed", phrases: 1, partial: false },
    });
    f.publish([consumed(), assistant("One answer.", "complete"), consumed("second")]);
    await submit();
    expect(f.prompt.mock.calls[1]?.[0].responseMode).toMatchObject({
      playback: { status: "working", phrases: 0 },
    });
    await submit();
    expect(f.prompt.mock.calls[2]?.[0].responseMode).toBe("voice");
  });
  it("only new assistant prose is synthesized in phrase order before the full answer completes", async () => {
    using f = fixture();
    await f.enter();
    f.publish([consumed(), assistant("First phrase. Second")]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    expect(f.synthesize.mock.calls[0]?.[0].text).toBe("First phrase.");
    f.publish([
      consumed(),
      assistant("First phrase. Second phrase.", "complete"),
      { id: "reason", kind: "reasoning", text: "Private thought", status: "complete" },
    ]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(2));
    expect(f.synthesize.mock.calls[1]?.[0].text).toBe("Second phrase.");
  });
  it("shows a loading-voice status while a reply's first audio is slow, and clears it when audio arrives", async () => {
    const audio = deferred<void>();
    using f = fixture({
      synthesize: async (_request, consume) => {
        await audio.promise;
        await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
      },
    });
    await f.enter();
    f.publish([consumed(), assistant("Slow first phrase. Next")]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Loading voice" })).toBeNull();
    const status = await screen.findByRole("button", { name: "Loading voice" }, { timeout: 2000 });
    expect(status.getAttribute("aria-busy")).toBe("true");
    await act(async () => audio.resolve());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Loading voice" })).toBeNull());
  });
  it("speaks a live completed reply even when no streaming projection was observed, but never replays durable reconnection history", async () => {
    using f = fixture();
    await f.enter();
    const project = createLiveMessageProjector();
    const input = { role: "user" as const, content: "A new request", timestamp: 100 };
    const reply = {
      role: "assistant" as const,
      content: [{ type: "text" as const, text: "A fast spoken answer." }],
      api: "openai-completions" as const,
      provider: "openai",
      model: "fixture",
      timestamp: 200,
      stopReason: "stop" as const,
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    const liveInput = project({ type: "message_start", message: input });
    project({ type: "message_start", message: reply });
    // Runtime coalescing can suppress all text deltas before message_end.
    const completed = project({ type: "message_end", message: reply });
    f.publish([...liveInput, ...completed]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    expect(f.synthesize.mock.calls[0]?.[0].text).toBe("A fast spoken answer.");
    const history = SessionManager.inMemory("/project");
    history.appendMessage(input);
    history.appendMessage(reply);
    history.appendMessage({
      ...reply,
      timestamp: 300,
      content: [{ type: "text", text: "An unseen historical answer." }],
    });
    const snapshot = projectConversationDisplay(history);
    f.publish(snapshot);
    expect(
      f.session.model.uiParts.some(
        (part) => part.kind === "text" && part.text === "An unseen historical answer.",
      ),
    ).toBe(true);
    await act(async () => {});
    expect(f.synthesize).toHaveBeenCalledTimes(1);
  });
  it("preserves comma context and synthesizes new sentences while earlier audio is still draining", async () => {
    using f = fixture({ drain: untilAborted });
    await f.enter();
    f.publish([consumed(), assistant("Hello, this isn't broken; it's one sentence. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
    expect(f.synthesize.mock.calls.map(([request]) => request.text)).toEqual([
      "Hello, this isn't broken; it's one sentence.",
    ]);
    const starts = vi.mocked(f.playback.start).mock.calls.length;
    f.publish([
      consumed(),
      assistant("Hello, this isn't broken; it's one sentence. Next sentence. "),
    ]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(2));
    expect(f.synthesize.mock.calls[1]?.[0].text).toBe("Next sentence.");
    expect(f.playback.enqueue).toHaveBeenCalledTimes(2);
    expect(f.playback.start).toHaveBeenCalledTimes(starts);
    expect(f.root.conversationModeStore.speaking).toBe(true);
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    expect(f.root.conversationModeStore.speaking).toBe(false);
  });
  it("entering never speaks historical messages or the reply already running at entry", async () => {
    using f = fixture();
    f.publish([assistant("Already running", "streaming")]);
    await f.enter();
    f.publish([assistant("Already running. More.", "complete")]);
    expect(f.synthesize).not.toHaveBeenCalled();
  });
  it("live-to-settled projection changes and repeated snapshots never synthesize the same phrase twice", async () => {
    using f = fixture();
    await f.enter();
    f.publish([consumed(), assistant("Speak once. ")]);
    expect(f.session.model.parts.find((part) => part.value.id === "answer")?.value).toMatchObject({
      renderKey: "reply-1",
      status: "streaming",
    });
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    f.publish([consumed(), assistant("Speak once. ", "complete", "durable-entry")]);
    expect(
      f.session.model.parts.find((part) => part.value.id === "durable-entry")?.value,
    ).toMatchObject({
      renderKey: "reply-1",
      status: "complete",
    });
    f.publish([consumed(), assistant("Speak once. ", "complete", "durable-entry")]);
    expect(f.synthesize).toHaveBeenCalledTimes(1);
  });
  it.each(["okay", "all right", "oh, I see", "don't stop", "the bus stop"])(
    "discards %s during output without silencing playback or submitting it",
    async (text) => {
      using f = fixture({ drain: untilAborted, transcribe: async () => text });
      await f.enter();
      f.publish([consumed(), assistant("Keep speaking. ")]);
      await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
      const stops = vi.mocked(f.playback.stop).mock.calls.length;
      await f.frames(0.1, 8);
      expect(f.playback.stop).toHaveBeenCalledTimes(stops);
      await f.frames(0, 33);
      expect(f.transcribe.mock.calls.filter(([request]) => request.final)).toHaveLength(1);
      expect(f.playback.stop).toHaveBeenCalledTimes(stops);
      expect(f.root.conversationModeStore.speaking).toBe(true);
      expect(f.root.conversationModeStore.transcript).toBe("");
      expect(f.prompt).not.toHaveBeenCalled();
      expect(f.abort).not.toHaveBeenCalled();
    },
  );
  it.each(["Stop!", "WAIT.", "Please stop.", "please wait"])(
    "allows the short explicit command %s to interrupt",
    async (text) => {
      using f = fixture({ drain: untilAborted, transcribe: async () => text });
      await f.enter();
      f.publish([consumed(), assistant("Speaking. ")]);
      await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
      const stops = vi.mocked(f.playback.stop).mock.calls.length;
      await f.frames(0.1, 2);
      expect(f.playback.stop).toHaveBeenCalledTimes(stops);
      await f.frames(0, 33);
      expect(f.playback.stop).toHaveBeenCalledTimes(stops + 1);
      expect(f.prompt.mock.calls[0]![0].text).toBe(text);
      expect(f.abort).not.toHaveBeenCalled();
    },
  );
  it("does not turn a tentative acknowledgment into a message when output finishes; ordinary short replies still work", async () => {
    const output = deferred<void>();
    using f = fixture({ drain: async () => output.promise, transcribe: async () => "all right" });
    await f.enter();
    f.publish([consumed(), assistant("First answer. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
    await f.frames(0.1, 8);
    await act(async () => output.resolve());
    await f.frames(0, 33);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.root.conversationModeStore.transcript).toBe("");
    await f.say();
    expect(f.prompt.mock.calls[0]![0].text).toBe("all right");
    expect(f.microphone.open).toHaveBeenCalledTimes(1);
  });
  it("expires tentative speech after three seconds, rejects late words and accepts a fresh interruption without restarting recognition", async () => {
    const recognition = deferred<string>();
    using f = fixture({ drain: untilAborted, transcribe: async () => recognition.promise });
    await f.enter();
    f.publish([consumed(), assistant("Still speaking. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    const releases = f.release.mock.calls.length;
    await settleTranscriptFrames();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await f.frames(0.1, 8);
    expect(f.transcribe).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(f.root.conversationModeStore.transcript).toBe("");
    await act(async () => recognition.resolve("Actually change that approach"));
    await f.frames(0.1, 8);
    await f.frames(0, 33);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    expect(f.prompt).not.toHaveBeenCalled();
    // A quiet boundary, not another three seconds of continuous noise, admits a fresh candidate.
    await f.frames(0.1, 8);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops + 1);
    await f.frames(0, 33);
    expect(f.prompt).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(releases);
    expect(f.microphone.open).toHaveBeenCalledTimes(1);
    // The fresh prompt scrolls the transcript. Its final frame starts Legend List's
    // one-second wheel listener reset. A leaked speech timer would still have two seconds left.
    await settleTranscriptFrames();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
  it.each(["mute", "exit"] as const)(
    "%s discards a pending interruption and its timer without accepting late recognition",
    async (action) => {
      const recognition = deferred<string>();
      let calls = 0;
      using f = fixture({
        drain: untilAborted,
        transcribe: async () => (++calls === 1 ? "all right" : recognition.promise),
      });
      await f.enter();
      f.publish([consumed(), assistant("Speaking. ")]);
      await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
      await settleTranscriptFrames();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      await f.frames(0.1, 8);
      expect(f.root.conversationModeStore.transcript).toBe("all right");
      await f.frames(0.1, 8);
      expect(vi.getTimerCount()).toBe(1);
      // Synchronous UI dispatch keeps this timer/cancellation test independent of user-event delays.
      fireEvent.click(
        screen.getByRole("button", {
          name: action === "mute" ? "Mute input" : "Exit voice mode",
        }),
      );
      expect(vi.getTimerCount()).toBe(0);
      expect(f.root.conversationModeStore.transcript).toBe("");
      const stops = vi.mocked(f.playback.stop).mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
        recognition.resolve("Actually change that approach");
      });
      expect(f.playback.stop).toHaveBeenCalledTimes(stops);
      expect(f.prompt).not.toHaveBeenCalled();
      expect(f.abort).not.toHaveBeenCalled();
      vi.useRealTimers();
    },
  );
  it("barge-in waits for four recognized words before silencing playback and rejects late synthesis without aborting agent work", async () => {
    const gate = deferred<void>();
    const recognition = deferred<string>();
    let consume: Parameters<Client["speechOutput"]["synthesize"]>[1] | undefined;
    using f = fixture({
      transcribe: async (request) =>
        request.final ? "Actually change that approach please" : recognition.promise,
      synthesize: async (_request, callback) => {
        consume = callback;
        await gate.promise;
      },
    });
    await f.enter();
    f.publish([consumed(), assistant("Speaking. ")]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    await f.frames(0.02, 10);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    await f.frames(0.1, 8);
    expect(f.transcribe).toHaveBeenCalledTimes(1);
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    await act(async () => recognition.resolve("Actually change that approach"));
    expect(f.playback.stop).toHaveBeenCalledTimes(stops + 1);
    await consume?.({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
    expect(f.playback.enqueue).not.toHaveBeenCalled();
    expect(f.abort).not.toHaveBeenCalled();
    await f.frames(0, 33);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
    expect(f.prompt.mock.calls[0]![0].text).toBe("Actually change that approach please");
    expect(f.prompt.mock.calls[0]![0].responseMode).toMatchObject({
      playback: { status: "interrupted", phrases: 0, partial: false },
    });
    gate.resolve();
  });
  it("barge-in suppresses the interrupted reply until the next user input is consumed rather than merely queued", async () => {
    using f = fixture({
      drain: untilAborted,
      transcribe: async () => "Actually change that approach",
    });
    await f.enter();
    f.publish([consumed(), assistant("Old. ")]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    await f.frames(0.1, 8);
    f.publish([
      consumed(),
      assistant("Old. Still old. "),
      { ...consumed("queued"), deliveryState: "queued" },
    ]);
    expect(f.synthesize).toHaveBeenCalledTimes(1);
    f.publish([
      consumed(),
      assistant("Old. Still old. ", "complete"),
      consumed("consumed-next"),
      { ...assistant("New. "), renderKey: "new-reply", id: "new-answer" },
    ]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(2));
    expect(f.synthesize.mock.calls[1]?.[0].text).toBe("New.");
  });
  it.each([
    "Repeat this request",
    '<skill name="fixture" location="/fixture/SKILL.md">\nInstructions\n</skill>\nRepeat this request',
  ])(
    "a settled projection of the same consumed input cannot undo barge-in (%s)",
    async (content) => {
      using f = fixture({
        drain: untilAborted,
        transcribe: async () => "Actually change that approach",
      });
      const history = SessionManager.inMemory("/project");
      const project = createLiveMessageProjector();
      const input = { role: "user" as const, content, timestamp: 100 };
      const live = project({ type: "message_start", message: input });
      await f.enter();
      f.publish([...live, assistant("Old answer. ")]);
      await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
      await f.frames(0.1, 8);
      history.appendMessage(input);
      const settled = projectConversationDisplay(history);
      f.publish([
        ...settled,
        assistant("Old answer. Interrupted remainder. "),
        { ...consumed("queued"), deliveryState: "queued" },
      ]);
      await act(async () => {});
      expect(f.synthesize.mock.calls.map(([request]) => request.text)).toEqual(["Old answer."]);

      // Identical words in a genuinely new Pi message still unlock its entire response.
      const next = { ...input, timestamp: 200 };
      const nextLive = project({ type: "message_start", message: next });
      f.publish([
        ...settled,
        assistant("Old answer. Interrupted remainder. ", "complete", "settled-answer"),
        ...nextLive,
        { ...assistant("Next answer starts here. "), id: "next-answer", renderKey: "reply-2" },
      ]);
      await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(2));
      expect(f.synthesize.mock.calls.map(([request]) => request.text)).toEqual([
        "Old answer.",
        "Next answer starts here.",
      ]);
      expect(f.session.model.uiParts.find((part) => part.id === "next-answer")).toMatchObject({
        text: "Next answer starts here. ",
      });
    },
  );
  it("muting stops input without sending it while allowing output and accepted agent work to continue", async () => {
    using f = fixture();
    await f.enter();
    await f.frames(0.1, 4);
    await f.user.click(screen.getByRole("button", { name: "Mute input" }));
    await f.frames(0, 10);
    expect(f.prompt).not.toHaveBeenCalled();
    f.publish([consumed(), assistant("Output while muted. ")]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    expect(f.abort).not.toHaveBeenCalled();
  });
  it("mute drains in-flight recognition without aborting the warm worker and keeps its words for the next message", async () => {
    const result = deferred<string>();
    const transcribe = vi
      .fn<Client["dictation"]["transcribe"]>()
      .mockImplementationOnce(() => result.promise)
      .mockImplementationOnce(async () => "Words before mute.")
      .mockImplementation(async (request) =>
        request.final ? "Recognized after mute" : "Progress",
      );
    using f = fixture({ transcribe });
    await f.enter();
    await f.frames(0.1, 8);
    await waitFor(() => expect(transcribe).toHaveBeenCalledOnce());
    const signal = transcribe.mock.calls[0]![1]?.signal;
    await f.user.click(screen.getByRole("button", { name: "Mute input" }));
    expect(signal?.aborted).toBe(false);
    await f.user.click(screen.getByRole("button", { name: "Unmute input" }));
    await waitFor(() => expect(f.microphone.open).toHaveBeenCalledTimes(2));
    // New PCM accumulates while the old inference drains, rather than being lost
    // behind a redundant prepare call on the shared native worker's queue.
    await f.frames(0.1, 8);
    expect(transcribe).toHaveBeenCalledOnce();
    await act(async () => result.resolve("Words before"));
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
    await f.frames(0, 33);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    expect(f.prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Words before mute. Recognized after mute",
      responseMode: "voice",
    });
    expect(f.root.conversationModeStore.phase).toBe("active");
    expect(f.abort).not.toHaveBeenCalled();
  });
  it("re-mute or exit during microphone startup stops late capture without replacing the latest one", async () => {
    for (const action of ["remute", "exit"] as const) {
      const gate = deferred<void>();
      const stop = vi.fn();
      let calls = 0;
      let signal: AbortSignal | undefined;
      const prepare = vi.fn(async () => {});
      using f = fixture({
        prepare,
        openMicrophone: async (_audio, captureSignal) => {
          if (++calls === 2) {
            signal = captureSignal;
            await gate.promise;
            return { stop, finish: async () => {}, discardPending: async () => {} };
          }
          return { stop: vi.fn(), finish: async () => {}, discardPending: async () => {} };
        },
      });
      await f.enter();
      await f.user.click(screen.getByRole("button", { name: "Mute input" }));
      await f.user.click(screen.getByRole("button", { name: "Unmute input" }));
      await waitFor(() => expect(calls).toBe(2));
      expect(signal?.aborted).toBe(false);
      expect(f.root.conversationModeStore.listening).toBe(false);
      await f.user.click(
        screen.getByRole("button", {
          name: action === "remute" ? "Mute input" : "Exit voice mode",
        }),
      );
      expect(signal?.aborted).toBe(true);
      // Start the latest capture before the obsolete device acquisition resolves.
      if (action === "remute") {
        await f.user.click(screen.getByRole("button", { name: "Unmute input" }));
        await waitFor(() => expect(f.microphone.open).toHaveBeenCalledTimes(3));
      }
      gate.resolve();
      await act(async () => {
        await gate.promise;
      });
      expect(stop).toHaveBeenCalledOnce();
      expect(f.root.conversationModeStore.listening).toBe(action === "remute");
      expect(f.root.conversationModeStore.phase).toBe(action === "remute" ? "active" : "off");
      expect(prepare).toHaveBeenCalledOnce();
      expect(f.abort).not.toHaveBeenCalled();
    }
  });
  it("nested fenced code never reaches synthesis while following streamed prose resumes exactly once", async () => {
    using f = fixture();
    await f.enter();
    let text = "";
    for (const chunk of [
      "``",
      "``markdown\n",
      "```ts\nSecret code sentence.\n",
      "```\nMore secret code.\n",
      "````not-a-close\nStill secret.\n",
    ]) {
      text += chunk;
      await act(async () => f.publish([consumed(), assistant(text)]));
      expect(f.synthesize).not.toHaveBeenCalled();
    }
    text += "`````  \nFollowing prose.\n";
    f.publish([consumed(), assistant(text)]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    f.publish([consumed(), assistant(text, "complete", "durable-entry")]);
    expect(f.synthesize).toHaveBeenCalledTimes(1);
    expect(f.synthesize.mock.calls[0]?.[0].text).toBe("Following prose.");
  });
  it("selection change, screen lock, exit and disposal send nothing, keep late words in the composer and release capture and playback", async () => {
    for (const action of ["selection", "lock", "exit", "disposal"] as const) {
      const gate = deferred<string>();
      const f = fixture({ transcribe: async () => gate.promise });
      await f.enter();
      await f.frames(0.1, 8);
      await f.frames(0, 33);
      let ended: Promise<void> | undefined;
      if (action === "selection") act(() => f.root.appShellStore.showSettings());
      else if (action === "disposal") f[Symbol.dispose]();
      else
        act(() => {
          ended = f.root.conversationModeStore.exit(action === "lock" ? "screen-locked" : "user");
        });
      expect(f.stopCapture).toHaveBeenCalled();
      gate.resolve("Late text");
      await act(async () => {
        await gate.promise;
        await ended;
      });
      if (action !== "disposal")
        await waitFor(() => expect(f.session.conversationTarget?.draft()).toBe("Late text"));
      expect(f.prompt).not.toHaveBeenCalled();
      expect(f.stopCapture).toHaveBeenCalled();
      expect(f.playback.stop).toHaveBeenCalled();
      expect(f.release).toHaveBeenCalled();
      f[Symbol.dispose]();
    }
  });
  it("voice mode suppresses only its composer while dictation stays enabled and resumes after exit", async () => {
    using f = fixture();
    act(() => f.root.dictationStore.applyState({ ...installedDictationState, status: "ready" }));
    render(
      <SettingsDictationSection
        store={f.root.dictationStore}
        prompts={f.root.settingsStore.cakePrompts}
        cleanup={f.root.settingsStore.speechCleanup}
      />,
    );
    const toggle = screen.getByRole("switch", { name: "Dictation mode" });
    await f.user.click(toggle);
    const input = screen.getByRole("combobox", { name: "Message" });
    await f.user.click(input);
    await waitFor(() => expect(f.root.dictationStore.phase).toBe("listening"));
    await f.enter();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await f.user.click(input);
    expect(
      screen.queryByText("Listening", { selector: '[data-slot="dictation-indicator"]' }),
    ).toBeNull();
    const opens = vi.mocked(f.microphone.open).mock.calls.length;
    // Allowed voices apply to both, so voice mode starts to listen again.
    act(() => f.root.speechInputSettingsStore.setDictationVoiceIds(["me"]));
    await waitFor(() => expect(f.microphone.open).toHaveBeenCalledTimes(opens + 1));
    await f.frames(0.1, 8);
    expect((input as HTMLTextAreaElement).value).toBe("Recognized speech");
    expect(f.transcribe.mock.lastCall?.[0]).toMatchObject({
      voiceIds: ["me"],
      speakerRoundId: expect.any(String),
    });
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    await f.user.click(input);
    await waitFor(() => expect(f.root.dictationStore.phase).toBe("listening"));
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(f.microphone.open).toHaveBeenCalledTimes(opens + 2);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
    await f.user.click(toggle);
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("turning dictation on or off does not disable voice mode or release its recognizer", async () => {
    using f = fixture();
    act(() => f.root.dictationStore.applyState({ ...installedDictationState, status: "ready" }));
    render(
      <SettingsDictationSection
        store={f.root.dictationStore}
        prompts={f.root.settingsStore.cakePrompts}
        cleanup={f.root.settingsStore.speechCleanup}
      />,
    );
    await f.enter();
    const releases = f.release.mock.calls.length;
    const toggle = screen.getByRole("switch", { name: "Dictation mode" });
    await f.user.click(toggle);
    expect(f.root.conversationModeStore.phase).toBe("active");
    await f.user.click(toggle);
    expect(f.root.conversationModeStore.phase).toBe("active");
    expect(f.release).toHaveBeenCalledTimes(releases);
  });
  it("recognition backlog or output quota failure stops voice resources, preserves agent work and exposes recoverable text", async () => {
    const gate = deferred<string>();
    using f = fixture({ transcribe: async () => gate.promise });
    await f.enter();
    await f.frames(0.1, 100);
    expect(f.root.conversationModeStore.phase).toBe("error");
    expect(f.abort).not.toHaveBeenCalled();
    gate.resolve("Ignored");
    f[Symbol.dispose]();
    using quota = fixture({
      synthesize: async () => {
        throw new Error("Quota exhausted");
      },
    });
    await quota.enter();
    quota.publish([consumed(), assistant("Visible answer. ")]);
    expect((await screen.findByRole("alert")).textContent).toContain("Quota exhausted");
    expect(quota.abort).not.toHaveBeenCalled();
    expect(
      quota.session.model.uiParts.some(
        (part) => part.kind === "text" && part.text === "Visible answer. ",
      ),
    ).toBe(true);
  });
  it.each([
    ["engine", "The local speech engine stopped. Re-enter voice mode to reload it."],
    ["playback", "Audio playback failed."],
  ])(
    "%s runtime errors appear as dismissible toasts and leave text chat usable",
    async (kind, message) => {
      const fail = async () => {
        throw new Error(message);
      };
      using f = fixture(kind === "playback" ? { enqueue: fail } : { synthesize: fail });
      await f.enter();
      f.publish([consumed(), assistant("Visible answer. ")]);
      expect((await screen.findByRole("alert")).textContent).toContain(message);
      expect(f.stopCapture).toHaveBeenCalled();
      expect(f.playback.stop).toHaveBeenCalled();
      expect(f.synthesize).toHaveBeenCalledTimes(1);
      expect(f.abort).not.toHaveBeenCalled();
      await f.user.click(screen.getByRole("button", { name: "Dismiss notification" }));
      expect(screen.queryByRole("alert")).toBeNull();
      await f.user.type(screen.getByRole("combobox", { name: "Message" }), "Continue in text");
      expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(
        false,
      );
      expect(f.synthesize).toHaveBeenCalledTimes(1);
    },
  );
  it("reports a successful-but-empty synthesis instead of silently leaving voice mode active", async () => {
    using f = fixture({ synthesize: async () => {} });
    await f.enter();
    f.publish([consumed(), assistant("Visible answer. ")]);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The speech engine returned no audio",
    );
    expect(f.root.conversationModeStore.phase).toBe("error");
    expect(f.synthesize).toHaveBeenCalledTimes(1);
    expect(f.abort).not.toHaveBeenCalled();
    await f.user.click(screen.getByRole("button", { name: "Technical details" }));
    expect(screen.getByRole("alert").textContent).toContain("synthesis-complete");
  });
  it("copies a metadata-only trace of successful speech from settings without synthesizing a preview", async () => {
    using f = fixture();
    await f.enter();
    f.publish([consumed(), assistant("Private spoken answer. ")]);
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalled());
    render(<SettingsSpeechSection speech={f.root.speechSettingsStore} />);
    await f.user.click(screen.getByRole("button", { name: "Copy voice diagnostics" }));
    await screen.findByRole("button", { name: "Voice diagnostics copied" });
    const report = await navigator.clipboard.readText();
    expect(report).toContain("first-audio");
    expect(report).toContain("synthesis-complete");
    expect(report).not.toContain("Private spoken answer");
    expect(report).not.toContain("New request");
    expect(report).not.toContain('"voiceId"');
    expect(report).not.toContain('"pcm"');
    expect(f.synthesize).toHaveBeenCalledTimes(1);
  });
  it("retains unaccepted recognized text in the error toast details for manual recovery", async () => {
    using f = fixture({
      synthesize: async () => {
        throw new Error("Invalid audio");
      },
    });
    await f.enter();
    await f.frames(0.1, 8);
    await waitFor(() => expect(f.root.conversationModeStore.transcript).toBe("Recognized speech"));
    f.publish([consumed(), assistant("Visible answer. ")]);
    await screen.findByRole("alert");
    await f.user.click(screen.getByRole("button", { name: "Technical details" }));
    expect(screen.getByRole("alert").textContent).toContain("Unaccepted speech: Recognized speech");
    expect(screen.getByRole("button", { name: "Copy full error details" })).toBeDefined();
    await f.user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("enters and speaks with the installed voice", async () => {
    using f = fixture();
    await f.enter();
    f.publish([consumed(), assistant("Speaking locally. ")]);
    await waitFor(() => expect(f.synthesize).toHaveBeenCalledTimes(1));
    expect(f.synthesize.mock.calls[0]?.[0].text).toBe("Speaking locally.");
    expect(f.playback.enqueue).toHaveBeenCalledTimes(1);
  });
  const download = "Download Phonon in Settings → Voice & Dictation before entering voice mode.";
  it.each([
    { name: "not downloaded", state: {}, message: download },
    { name: "first download", state: { installing: true }, message: download },
    {
      name: "engine missing",
      state: { installed: true, engineAvailable: false },
      message: "Cake's bundled speech engine is missing. Reinstall or update Cake.",
    },
    {
      name: "unsupported computer",
      state: { engine: null },
      message: "Local speech requires Apple Silicon and macOS 14 or later.",
    },
  ] as const)("says why voice mode cannot speak ($name)", async ({ state, message }) => {
    using f = fixture();
    act(() =>
      f.root.speechSettingsStore.applySettings(speechOutputSettings(localSpeechState(state))),
    );
    await f.user.click(screen.getByRole("button", { name: "Enter voice mode" }));
    await screen.findByText(message);
    expect(f.synthesize).not.toHaveBeenCalled();
    expect(f.playback.start).not.toHaveBeenCalled();
    await f.user.type(screen.getByRole("combobox", { name: "Message" }), "Text still works");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
  it("the speed slider commits through the service and reflects its authoritative projection", async () => {
    using f = fixture();
    render(<SettingsSpeechSection speech={f.root.speechSettingsStore} />);
    const slider = screen.getByRole("slider", { name: "Speaking speed" });
    expect(slider.getAttribute("min")).toBe("1");
    expect(slider.getAttribute("max")).toBe("2");
    fireEvent.change(slider, { target: { value: "1.15" } });
    expect(screen.getByText("1.15×")).toBeDefined();
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(f.setSpeed).toHaveBeenCalledWith(1.15, expect.any(Object)));
    expect((slider as HTMLInputElement).value).toBe("1.15");
    expect(f.synthesize).not.toHaveBeenCalled();
  });
});

describe("taking turns with the agent", () => {
  /** In the chat, with an agent that works and then speaks until the test lets it finish. */
  async function talking(options: Parameters<typeof fixture>[0] = {}) {
    const mic = liveMicrophone();
    let output = deferred<void>();
    const f = fixture({
      interruptions: false,
      openMicrophone: mic.microphone.open,
      // A hiss sounds like speech to the detector, but it has no words.
      transcribe: async (audio) => (await mic.dictation.transcribe!(audio)).replace("hiss", ""),
      drain: async (signal) => Promise.race([output.promise, untilAborted(signal)]),
      ...options,
    });
    await f.enter();
    await settleTranscriptFrames();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await mic.wait(300);
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    const answer = assistant("The queue is a list of messages.", "complete");
    return {
      ...f,
      mic,
      stopped: () => vi.mocked(f.playback.stop).mock.calls.length > stops,
      work: () => f.publish([consumed()], true),
      speak: async (streaming = false) => {
        f.publish([consumed(), answer], streaming);
        await mic.wait(100);
      },
      /** The voice ends. */
      finish: () =>
        act(async () => {
          output.resolve();
          await vi.advanceTimersByTimeAsync(0);
          output = deferred();
        }),
      rest: () => f.publish([consumed(), answer], false),
      draft: () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" }).value,
      controls: () => screen.queryByRole("group", { name: "Unsent words" }),
      notice: () => screen.queryByText("Sent when the agent is done"),
      click: async (name: string) => {
        fireEvent.click(screen.getByRole("button", { name }));
        await act(async () => vi.advanceTimersByTimeAsync(0));
      },
      sent: () => f.prompt.mock.calls.map(([{ text }]) => text),
      [Symbol.dispose]: () => f[Symbol.dispose](),
    };
  }

  it("keeps what is said while it works and speaks, and sends it with what follows", async () => {
    using f = await talking();
    f.work();
    await f.mic.say("check the tests");
    await f.mic.wait(5_000);
    expect(f.draft()).toBe("check the tests");
    expect(f.controls()).not.toBeNull();
    expect(f.notice()).not.toBeNull();
    // A sentence that begins while it works and ends while it speaks.
    await f.mic.say("and the");
    await f.speak(true);
    await f.mic.say("docs");
    await f.mic.say("stop");
    await f.mic.wait(5_000);
    expect(f.draft()).toBe("check the tests and the docs stop");
    expect(f.stopped()).toBe(false);
    // The voice was a lead-in. The work goes on.
    await f.finish();
    await f.mic.wait(5_000);
    expect(f.sent()).toEqual([]);

    f.rest();
    await f.mic.wait(2_000);
    expect(f.notice()).toBeNull();
    await f.mic.say("please");
    await f.mic.wait(2_500);
    expect(f.sent()).toEqual([]);
    await f.mic.wait(1_000);
    expect(f.sent()).toEqual(["check the tests and the docs stop please"]);
    expect(f.draft()).toBe("");
  });

  it("sends the kept words after a pause of their own, also if only noise follows", async () => {
    using f = await talking();
    await f.speak();
    await f.mic.say("check the tests");
    await f.mic.wait(5_000);
    await f.finish();
    await f.mic.wait(2_500);
    expect(f.sent()).toEqual([]);
    await f.mic.say("hiss");
    await f.mic.wait(3_500);
    expect(f.sent()).toEqual(["check the tests"]);
  });

  it("asks the end-of-speech model about them once it is the user's turn", async () => {
    const verdicts = [chosen("unfinished", 0.1), chosen("finished", 0.95)];
    const model = speechEndFixture(async () => verdicts.shift()!);
    using f = await talking({ speechEnd: model });
    await f.speak();
    await f.mic.say("check the");
    await f.mic.wait(5_000);
    expect(model.asked()).toEqual([]);
    expect(screen.queryByText("Not finished yet?")).toBeNull();
    await f.finish();
    await f.mic.wait(5_000);
    expect(model.asked()).toEqual(["check the"]);
    expect(screen.queryByText("Not finished yet?")).not.toBeNull();
    expect(f.sent()).toEqual([]);
    await f.mic.say("tests");
    await f.mic.wait(1_500);
    expect(model.asked()).toEqual(["check the", "check the tests"]);
    expect(f.sent()).toEqual(["check the tests"]);
  });

  it.each(["works", "speaks"])("sends at once with Send while it %s", async (activity) => {
    using f = await talking();
    if (activity === "works") f.work();
    else await f.speak(true);
    await f.mic.say("check the tests");
    await f.click("Send now");
    await f.mic.wait(400);
    expect(f.sent()).toEqual(["check the tests"]);
    expect(f.draft()).toBe("");
    expect(f.stopped()).toBe(activity === "speaks");
    expect(f.abort).not.toHaveBeenCalled();
    await f.mic.wait(5_000);
    expect(f.sent()).toHaveLength(1);
  });

  it("stops the voice also when the message box sends the kept words", async () => {
    using f = await talking();
    await f.speak();
    await f.mic.say("check the tests");
    await f.mic.wait(500);
    await f.click("Send");
    await f.mic.wait(400);
    expect(f.sent()).toEqual(["check the tests"]);
    expect(f.stopped()).toBe(true);
    expect(f.prompt.mock.calls[0]![0].responseMode).toMatchObject({
      mode: "voice",
      playback: { status: "interrupted" },
    });
  });

  it("drops the kept words with Clear, and goes on speaking", async () => {
    using f = await talking();
    await f.speak();
    await f.mic.say("check the tests");
    await f.click("Clear what you said");
    expect(f.draft()).toBe("");
    expect(f.controls()).toBeNull();
    expect(f.notice()).toBeNull();
    await f.mic.wait(500);
    expect(f.stopped()).toBe(false);
    await f.finish();
    await f.mic.wait(5_000);
    expect(f.sent()).toEqual([]);
    await f.mic.say("check the docs");
    await f.mic.wait(3_500);
    expect(f.sent()).toEqual(["check the docs"]);
  });

  it("only silences the voice with Stop answer, and then it is the user's turn", async () => {
    using f = await talking();
    await f.speak();
    await f.mic.say("check the tests");
    await f.click("Stop answer");
    expect(f.stopped()).toBe(true);
    expect(f.sent()).toEqual([]);
    expect(f.abort).not.toHaveBeenCalled();
    expect(f.root.conversationModeStore.phase).toBe("active");
    expect(screen.queryByRole("button", { name: "Stop answer" })).toBeNull();
    await f.mic.say("and the docs");
    await f.mic.wait(3_500);
    expect(f.sent()).toEqual(["check the tests and the docs"]);
  });

  it("does not send the kept words by itself after the countdown is cancelled", async () => {
    using f = await talking();
    await f.speak();
    await f.mic.say("check the tests");
    await f.finish();
    await f.mic.wait(2_500);
    await f.click("Cancel automatic send");
    await f.mic.wait(5_000);
    expect(f.sent()).toEqual([]);
    expect(f.draft()).toBe("check the tests");
  });
});

describe("Send and Clear for what was said", () => {
  const PAUSE_MS = 3_000;
  const composer = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
  const controls = () => screen.queryByRole("group", { name: "Unsent words" });
  const click = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
  };
  async function enter(options: Parameters<typeof fixture>[0] = {}) {
    const mic = liveMicrophone();
    const f = fixture({
      openMicrophone: mic.microphone.open,
      transcribe: mic.dictation.transcribe!,
      ...options,
    });
    await f.enter();
    await settleTranscriptFrames();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await mic.wait(300);
    return {
      ...f,
      mic,
      sent: () => f.prompt.mock.calls.map(([{ text }]) => text),
      [Symbol.dispose]: () => f[Symbol.dispose](),
    };
  }
  const states = ["listening", "in a pause", "holding an unfinished turn", "muted"] as const;
  /** Says "move this over there" and stops in one of the states. */
  async function talk(state: (typeof states)[number]) {
    const unfinished = state === "holding an unfinished turn";
    const verdicts = [chosen("unfinished", 0.1)];
    const f = await enter(
      unfinished
        ? { speechEnd: speechEndFixture(async () => verdicts.shift() ?? chosen("finished", 0.95)) }
        : {},
    );
    expect(controls()).toBeNull();
    await f.mic.say("move this over there");
    if (state === "in a pause") await f.mic.wait(PAUSE_MS - 1_000);
    if (unfinished) {
      await f.mic.wait(PAUSE_MS + 500);
      expect(screen.getByText("Not finished yet?")).toBeDefined();
    }
    if (state === "muted") await click("Mute input");
    expect(controls()).not.toBeNull();
    expect(f.sent()).toEqual([]);
    return f;
  }
  async function goOn(f: Awaited<ReturnType<typeof enter>>, words: string) {
    if (f.root.conversationModeStore.muted) await click("Unmute input");
    await f.mic.say(words);
    await f.mic.wait(PAUSE_MS + 500);
  }

  it.each(states)("sends every word once while %s", async (state) => {
    using f = await talk(state);
    await click("Send now");
    await f.mic.wait(400);
    expect(f.sent()).toEqual(["move this over there"]);
    expect(controls()).toBeNull();
    expect(composer().value).toBe("");
    expect(f.root.conversationModeStore.muted).toBe(state === "muted");
    await f.mic.wait(PAUSE_MS * 2);
    expect(f.sent()).toHaveLength(1);
    await goOn(f, "and rename it");
    expect(f.sent().slice(1)).toEqual(["and rename it"]);
  });

  it.each(states)("clears every word but not typed text while %s", async (state) => {
    using f = await talk(state);
    fireEvent.change(composer(), { target: { value: `Please ${composer().value}` } });
    await click("Clear what you said");
    expect(controls()).toBeNull();
    expect(composer().value).toBe("Please");
    await f.mic.wait(PAUSE_MS * 2);
    expect(f.sent()).toEqual([]);
    expect(composer().value).toBe("Please");
    expect(f.root.conversationModeStore.phase).toBe("active");
    expect(f.root.conversationModeStore.muted).toBe(state === "muted");
    await goOn(f, "draw a queue");
    expect(f.sent()).toEqual(["Please draw a queue"]);
  });

  it("waits for the last words after Send, and sends them with the rest", async () => {
    const last = deferred<void>();
    const mic = liveMicrophone();
    using f = await enter({
      openMicrophone: mic.microphone.open,
      transcribe: async (audio, settings) => {
        const text = await mic.dictation.transcribe!(audio, settings);
        if (audio.final) await last.promise;
        return text;
      },
    });
    await mic.say("move this over there");
    await click("Send now");
    await mic.wait(1_000);
    expect(f.sent()).toEqual([]);
    expect(screen.getByRole("button", { name: "Send now" })).toHaveProperty("disabled", true);
    await act(async () => last.resolve());
    await mic.wait(300);
    expect(f.sent()).toEqual(["move this over there"]);
  });

  it("drops words that are recognized only after Clear", async () => {
    const last = deferred<void>();
    const mic = liveMicrophone();
    using f = await enter({
      openMicrophone: mic.microphone.open,
      transcribe: async (audio, settings) => {
        const text = await mic.dictation.transcribe!(audio, settings);
        if (audio.final) await last.promise;
        return text;
      },
    });
    await mic.say("move this over there");
    await click("Mute input");
    await click("Clear what you said");
    await act(async () => last.resolve());
    await mic.wait(PAUSE_MS);
    expect(composer().value).toBe("");
    expect(f.sent()).toEqual([]);
    expect(f.root.conversationModeStore.muted).toBe(true);
  });
});

describe("every answer is spoken or has a reason", () => {
  const row = (
    text: string,
    id: string,
    extra: Partial<Extract<UiPart, { kind: "text" }>> = {},
  ): UiPart => ({ kind: "text", role: "assistant", id, text, status: "complete", ...extra });
  const tool = (id: string): UiPart => ({
    kind: "tool",
    id,
    name: "read",
    input: "{}",
    state: "success",
  });

  it("speaks a short integration answer that arrives complete, with an entry ID and no time", async () => {
    using f = fixture();
    await f.enter();
    const parts = [consumed(), row("Yes, it works.", "msg:text:0", { entryId: "uuid" })];
    f.publish(parts);
    await waitFor(() => expect(f.replies()).toEqual([["spoken", undefined]]));
    f.publish(parts);
    // Antigravity stores what it streamed under another ID.
    f.publish([consumed(), row("Yes, it works.", "stored:text", { entryId: "stored" })]);
    await act(async () => {});
    expect(f.spoken()).toEqual(["Yes, it works."]);
    expect(f.replies()).toEqual([["spoken", undefined]]);
  });
  /** A live row as Claude's session reports it: everything that has arrived of the message. */
  const arrived = (text: string, status: "streaming" | "complete" = "streaming") =>
    withVoiceLine(row(text, "piece", { status }));
  it("asks for the first sentence once it is complete, while the rest of the answer still arrives", async () => {
    using f = fixture({ streaming: true });
    await f.enter();
    const pieces = ["[", "[cake:answer]] Version 3.", "5 reads index.", "ts first..", "."];
    let text = "";
    for (const piece of pieces) {
      text += piece;
      f.publish([consumed(), arrived(text)]);
      await act(async () => {});
      expect(f.spoken(), text).toEqual([]);
    }
    const first = "Version 3.5 reads index.ts first...";
    text += " Shall";
    f.publish([consumed(), arrived(text)]);
    await waitFor(() => expect(f.spoken()).toEqual([first]));
    text += " I change it?\nOnly in the chat. ";
    f.publish([consumed(), arrived(text)]);
    await waitFor(() => expect(f.spoken()).toEqual([first, "Shall I change it?"]));
    f.publish([consumed(), arrived(text + "More.", "complete")]);
    await waitFor(() => expect(f.replies()).toEqual([["spoken", undefined]]));
    expect(f.spoken()).toEqual([first, "Shall I change it?"]);
  });
  it.each([
    ["only a part of its marker", ["[", "[cake:answer]]"], undefined],
    ["text", ["[", "[cake:answer]] Yes"], expect.any(Number)],
  ])("logs when the first text of an answer arrived, if %s did", async (_, pieces, expected) => {
    using f = fixture({ streaming: true });
    await f.enter();
    await f.say();
    let text = "";
    for (const piece of pieces) f.publish([consumed(), arrived((text += piece))]);
    await act(async () => f.root.conversationModeStore.exit());
    const turn = f.traced().find((event) => event.step === "turn");
    expect(turn).toMatchObject({ shownMs: expect.any(Number) });
    expect(turn?.firstTextMs).toEqual(expected);
  });
  it("still treats older integration rows as history when they are paged in", async () => {
    using f = fixture();
    await f.enter();
    f.publish([
      row("An old answer.", "old", { entryId: "old" }),
      consumed(),
      row("A new answer.", "new", { entryId: "new" }),
    ]);
    await waitFor(() => expect(f.spoken()).toEqual(["A new answer."]));
    expect(f.replies()).toEqual([["spoken", undefined]]);
  });
  it("speaks a marked line after a line break, and a result that answers the user directly", async () => {
    using f = fixture();
    await f.enter();
    const first = [
      consumed(),
      row("\n\nIt is ready.\nMore detail.", "one", { voiceLine: "answer" }),
    ];
    f.publish(first);
    await waitFor(() => expect(f.replies()).toHaveLength(1));
    f.publish([
      ...first,
      consumed("second"),
      row("Tests passed.\nMore detail.", "two", { voiceLine: "result", renderKey: "two" }),
    ]);
    await waitFor(() => expect(f.spoken()).toEqual(["It is ready.", "Tests passed."]));
  });
  it("streams a direct result to its end instead of stopping after its first sentence", async () => {
    using f = fixture({ streaming: true });
    await f.enter();
    const publish = (text: string, status: "streaming" | "complete") =>
      f.publish([consumed(), row(text, "one", { voiceLine: "result", status })]);
    publish("First. ", "streaming");
    await waitFor(() => expect(f.spoken()).toEqual(["First."]));
    publish("First. Second.", "complete");
    await waitFor(() => expect(f.spoken()).toEqual(["First.", "Second."]));
  });
  it("says that the details are in the chat when nothing in the answer can be read aloud", async () => {
    using f = fixture();
    await f.enter();
    f.publish([
      consumed(),
      row("Let me look.", "progress"),
      tool("t"),
      row("```ts\nrun();\n```", "code"),
    ]);
    await waitFor(() =>
      expect(f.spoken()).toEqual(["Let me look.", "The details are in the chat."]),
    );
    await waitFor(() => expect(f.replies()).toHaveLength(2));
    expect(f.traced().at(-1)).toMatchObject({ outcome: "spoken", substituted: true });
  });
  it("does not add that line to an answer that was spoken, is still running, or is display only", async () => {
    const options = { streaming: true };
    using f = fixture(options);
    await f.enter();
    const code = row("```ts\nrun();\n```\n", "code");
    f.publish([consumed(), code]);
    await act(async () => {});
    expect(f.spoken()).toEqual([]);
    options.streaming = false;
    f.publish([consumed(), code, row("Run that.", "after")]);
    await waitFor(() => expect(f.spoken()).toEqual(["Run that."]));
    f.publish([
      consumed(),
      code,
      row("Run that.", "after"),
      consumed("second"),
      row("For reading.", "display", { voiceLine: "display" }),
    ]);
    await waitFor(() =>
      expect(f.replies()).toEqual(
        expect.arrayContaining([
          ["silent", "nothing-to-say"],
          ["spoken", undefined],
          ["silent", "display-only"],
        ]),
      ),
    );
    expect(f.spoken()).toEqual(["Run that."]);
  });
  it("speaks the next answer after a false interruption, but not the rest of the interrupted one", async () => {
    let final = "";
    using f = fixture({
      streaming: true,
      drain: untilAborted,
      transcribe: async (request) => (request.final ? final : "Actually change that approach"),
    });
    await f.enter();
    f.publish([consumed(), row("Checking. ", "one", { status: "streaming" })]);
    await waitFor(() => expect(f.spoken()).toEqual(["Checking."]));
    await f.frames(0.1, 8);
    await waitFor(() => expect(f.replies()).toEqual([["silent", "interrupted"]]));
    const old = row("Checking. Still checking.", "one");
    f.publish([consumed(), old, tool("t"), row("It is fixed.", "two")]);
    expect(f.spoken()).toEqual(["Checking."]);
    // The final recognition withdraws the words: it was noise.
    await f.frames(0, 33);
    await waitFor(() => expect(f.spoken()).toEqual(["Checking.", "It is fixed."]));
    expect(f.prompt).not.toHaveBeenCalled();

    final = "Actually change that approach please";
    await f.frames(0.1, 8);
    f.publish([consumed(), old, tool("t"), row("It is fixed.", "two"), row("Also this.", "three")]);
    await f.frames(0, 33);
    await waitFor(() => expect(f.prompt).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(f.spoken()).toEqual(["Checking.", "It is fixed."]);
    expect(f.replies().at(-1)).toEqual(["silent", "interrupted"]);
  });
  it("records why an answer stayed silent, without any of its text", async () => {
    using f = fixture({ streaming: true, drain: untilAborted });
    f.publish([consumed("earlier"), row("Running at entry", "running", { status: "streaming" })]);
    await f.enter();
    f.publish([
      consumed("earlier"),
      row("Running at entry. Secret.", "running"),
      row("Asked earlier. Secret.", "earlier-answer"),
    ]);
    f.publish([
      consumed("earlier"),
      consumed(),
      row("Secret half", "cut", { status: "error" }),
      row("Secret old one.", "old", { requestedAt: 1, entryId: "old" }),
      row("Secret playing. ", "playing", { status: "streaming" }),
    ]);
    await waitFor(() => expect(f.spoken()).toEqual(["Secret playing."]));
    await act(async () => f.root.conversationModeStore.exit());
    expect(f.replies()).toEqual([
      ["silent", "asked-before-voice-mode"],
      ["silent", "asked-before-voice-mode"],
      ["silent", "incomplete"],
      ["silent", "history"],
      ["silent", "voice-mode-ended"],
    ]);
    expect(f.traced()[1]).toMatchObject({ step: "started", agent: "pi" });
    expect(f.traced().at(-1)).toMatchObject({ step: "ended", reason: "user" });
    for (const event of f.traced()) Schema.decodeUnknownSync(VoiceTraceEvent)(event);
    expect(JSON.stringify(f.traced())).not.toMatch(/Secret|project|New request/);
  });
  it("records the largest gaps inside and between the sentences of a reply", async () => {
    const buffers: ((duration: number, gap: number, held?: number) => void)[] = [];
    const marks: (() => void)[] = [];
    const sound = { encoding: "pcm_s16le" as const, sampleRate: 24_000, pcm: "AAA=" };
    using f = fixture({
      drain: untilAborted,
      mark: (callback) => marks.push(callback),
      synthesize: async (_request, consume) => {
        for (let i = 0; i < 3; i++) await consume(sound);
      },
      enqueue: async (_audio, _signal, ended) => {
        if (ended) buffers.push(ended);
      },
    });
    await f.enter();
    f.publish([consumed(), assistant("Secret one. Secret two.", "complete")]);
    await waitFor(() => expect(marks).toHaveLength(2));
    // The wait before the first sound of a reply, and for the device to start, is no gap in it.
    for (const [index, [gap, held]] of [
      [900, 440],
      [170.4, 2],
      [0, 60.2],
      [320, 0],
      [0, 0],
      [41, 0],
    ].entries())
      buffers[index]!(80, gap!, held);
    for (const mark of marks) mark();
    const lines = () => f.traced().filter(({ step }) => step === "reply");
    await waitFor(() => expect(lines()).toHaveLength(1));
    const [reply] = lines();
    expect(reply).toMatchObject({
      outcome: "spoken",
      played: 2,
      gapInsideMs: 170,
      gapBetweenMs: 320,
      heldMs: 60,
    });
    expect(Schema.decodeUnknownSync(VoiceTraceEvent)(reply)).toEqual(reply);
    expect(JSON.stringify(reply)).not.toContain("Secret");
  });
  it("records what became of the speech it picked up, without the words", async () => {
    let words = "Secret words";
    using f = fixture({ transcribe: async () => words });
    const heard = () =>
      f
        .traced()
        .flatMap((event) =>
          event.step === "heard" ? [[event.outcome, event.reason, event.recognized]] : [],
        );
    await f.enter();
    await f.frames(0.1, 8);
    const message = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
    await waitFor(() => expect(message.value).toBe("Secret words"));
    await f.user.type(message, "!");
    await f.frames(0, 33);
    await waitFor(() => expect(heard()).toEqual([["kept", "edited", true]]));
    expect(f.prompt).not.toHaveBeenCalled();
    words = "";
    await f.frames(0.1, 4);
    await f.frames(0, 33);
    await waitFor(() => expect(heard()[1]).toEqual(["empty", undefined, false]));
    words = "Secret words";
    await f.say();
    await waitFor(() => expect(heard()[2]).toEqual(["sent", undefined, true]));
    await f.frames(0.1, 8);
    await f.user.click(screen.getByRole("button", { name: "Mute input" }));
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    expect(
      f
        .traced()
        .slice(-4)
        .map(({ step }) => step),
    ).toEqual(["muted", "heard", "turn", "ended"]);
    expect(heard()[3]).toEqual(["stopped", undefined, true]);
    const ended = f.traced().at(-1);
    expect(ended).toMatchObject({ step: "ended", reason: "user", peak: 0.1 });
    expect(ended?.step === "ended" && ended.speechMs).toBeGreaterThan(0);
    for (const event of f.traced()) Schema.decodeUnknownSync(VoiceTraceEvent)(event);
    expect(JSON.stringify(f.traced())).not.toMatch(/Secret/);
  });
  it("shows why voice mode stopped until the user dismisses it, but not after the user's own exit", async () => {
    using f = fixture();
    await f.enter();
    await f.user.click(screen.getByRole("button", { name: "Exit voice mode" }));
    expect(screen.queryByText(/Voice mode ended/)).toBeNull();
    await f.enter();
    await act(async () => f.root.conversationModeStore.exit("sleep"));
    expect(screen.getByRole("status").textContent).toContain("the Mac went to sleep");
    await act(async () => f.root.conversationModeStore.exit());
    await f.user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Voice mode ended/)).toBeNull();
  });
  it("ends without a notice in either chat when the user opens another one", async () => {
    using f = fixture();
    await f.enter();
    const opened = f.root.sessionRegistry.load("two", "/project");
    await act(async () => {
      f.root.navigationStore.selectProjectSession("two");
      f.root.projectWorkbenchStore.showLoadedSession("two");
      applyConversationUpdate(opened.model, {
        _tag: "Snapshot",
        revision: 1,
        snapshot: conversationSnapshot("two", []),
      });
    });
    render(
      <StoreProvider store={f.root.dictationStore}>
        <Chat
          store={opened.conversationSessionStore.chatStore}
          embedded
          composerFocusEnabled={false}
        />
      </StoreProvider>,
    );
    expect(screen.getAllByRole("combobox", { name: "Message" })).toHaveLength(2);
    expect(f.root.conversationModeStore.phase).toBe("off");
    expect(f.stopCapture).toHaveBeenCalled();
    expect(f.traced().at(-1)).toMatchObject({ step: "ended", reason: "chat-changed" });
    expect(screen.queryAllByText(/Voice mode ended/)).toEqual([]);
  });
  it("stops with a reason when another Cake window starts listening", async () => {
    using f = fixture();
    await f.enter();
    act(() =>
      f.root.dictationStore.applyState({
        ...installedDictationState,
        captureOwner: "other-window",
        captureClaim: Number.MAX_SAFE_INTEGER,
      }),
    );
    await act(async () => {});
    if (f.root.conversationModeStore.phase === "active")
      act(() =>
        f.root.dictationStore.applyState({
          ...installedDictationState,
          captureOwner: "other-window",
          captureClaim: Number.MAX_SAFE_INTEGER,
        }),
      );
    expect(f.root.conversationModeStore.phase).toBe("off");
    expect(screen.getByText(/another Cake window started listening/)).toBeDefined();
  });
  it("says that the microphone is on", async () => {
    using f = fixture();
    await f.enter();
    expect(screen.getByRole("button", { name: "Mute input" }).textContent).toBe("Mic on");
    await f.user.click(screen.getByRole("button", { name: "Mute input" }));
    expect(screen.getByRole("button", { name: "Unmute input" }).textContent).toBe("Mic off");
  });
  it("opens a dropped microphone again while the voice goes on, and gives up after three failures", async () => {
    let failures = 0;
    using f = fixture({
      drain: untilAborted,
      openMicrophone: async () => {
        if (failures-- > 0) throw new DOMException("Busy", "NotReadableError");
        return { stop() {}, finish: async () => {}, discardPending: async () => {} };
      },
    });
    await f.enter();
    f.publish([consumed(), row("Speaking. ", "one", { status: "streaming" })]);
    await waitFor(() => expect(f.spoken()).toEqual(["Speaking."]));
    const stops = vi.mocked(f.playback.stop).mock.calls.length;
    vi.useFakeTimers();
    await f.dropMicrophone();
    expect(screen.getByRole("button", { name: "Reconnecting microphone" })).toBeDefined();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(f.root.conversationModeStore).toMatchObject({ phase: "active", listening: true });
    expect(screen.getByRole("button", { name: "Mute input" })).toBeDefined();
    expect(f.playback.stop).toHaveBeenCalledTimes(stops);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));

    failures = 3;
    await f.dropMicrophone();
    await act(async () => vi.advanceTimersByTimeAsync(6_000));
    expect(f.root.conversationModeStore.phase).toBe("error");
    expect(screen.getByText(/^Voice mode ended\. The microphone stopped/)).toBeDefined();
    const steps = f.traced().filter(({ step }) => step !== "reply");
    expect(steps).toMatchObject([
      { step: "started" },
      { step: "microphone-retry", attempt: 1, code: "ended" },
      { step: "microphone-retry", attempt: 1, code: "ended" },
      { step: "microphone-retry", attempt: 2, code: "busy" },
      { step: "microphone-retry", attempt: 3, code: "busy" },
      { step: "ended", reason: "microphone" },
    ]);
  });
  it.each([
    ["speech-engine-stalled", 60_000, { synthesize: () => new Promise<void>(() => {}) }],
    ["playback-stalled", 15_000, { drain: untilAborted }],
    ["playback-stalled", 15_000, { enqueue: () => new Promise<void>(() => {}) }],
  ] as const)("ends with a visible error on %s after %i ms", async (reason, limit, options) => {
    using f = fixture(options);
    await f.enter();
    vi.useFakeTimers();
    f.publish([consumed(), row("An answer.", "one")]);
    await act(async () => vi.advanceTimersByTimeAsync(limit - 1000));
    expect(f.root.conversationModeStore.phase).toBe("active");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(f.root.conversationModeStore.phase).toBe("error");
    expect(screen.getByRole("alert").textContent).toMatch(/stopped (responding|moving)/);
    expect(f.traced().at(-1)).toMatchObject({ step: "ended", reason });
  });
});

describe("a spoken line before a tool call", () => {
  const usage = {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const message = (
    timestamp: number,
    content: AssistantMessage["content"],
    stopReason: AssistantMessage["stopReason"] = "toolUse",
  ): AssistantMessage => ({
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "openai",
    model: "fixture",
    timestamp,
    stopReason,
    usage,
  });
  const call = (task: string) => ({
    type: "toolCall" as const,
    id: "launch",
    name: "cake",
    arguments: { command: "subagents.start", input: { task } },
  });
  /** What Pi streams, as Cake projects it. */
  const agent = (f: ReturnType<typeof fixture>) => {
    const project = createLiveMessageProjector();
    const rows = new Map<string, UiPart>();
    const show = (parts: readonly UiPart[]) => {
      for (const part of parts) rows.set(part.id, part);
      f.publish([...rows.values()]);
    };
    show(
      project({
        type: "message_start",
        message: { role: "user", content: "Why is the build slow?", timestamp: 100 },
      }),
    );
    return {
      stream: (partial: AssistantMessage) => {
        const contentIndex = partial.content.length - 1;
        const calling = partial.content[contentIndex]?.type === "toolCall";
        show(
          project({
            type: "message_update",
            message: partial,
            assistantMessageEvent: {
              type: calling ? "toolcall_delta" : "text_delta",
              contentIndex,
              delta: "",
              partial,
            },
          }),
        );
      },
      end: (done: AssistantMessage) => show(project({ type: "message_end", message: done })),
      result: (isError: boolean) =>
        show(
          partsFromMessage(
            {
              role: "toolResult",
              toolCallId: "launch",
              toolName: "cake",
              content: [{ type: "text", text: isError ? "No worker is free" : "Started" }],
              isError,
              timestamp: 300,
            },
            "result",
          ),
        ),
    };
  };
  const lead = { type: "text" as const, text: "[[cake:ack]] I'll have the build checked." };

  it.each([
    ["succeeds", false, "[[cake:display]] A subagent is checking the build.", []],
    ["fails", true, "[[cake:answer]] I couldn't start the check.", ["I couldn't start the check."]],
  ] as const)(
    "is heard while the call is still being written, once, also if the call %s",
    async (_outcome, isError, final, later) => {
      using f = fixture({ streaming: true });
      await f.enter();
      const pi = agent(f);
      pi.stream(message(200, [lead]));
      await act(async () => {});
      // The sentence could still go on.
      expect(f.spoken()).toEqual([]);

      pi.stream(message(200, [lead, call("")]));
      await waitFor(() => expect(f.playback.enqueue).toHaveBeenCalledTimes(1));
      expect(f.spoken()).toEqual(["I'll have the build checked."]);

      pi.stream(message(200, [lead, call("Find out why")]));
      pi.end(message(200, [lead, call("Find out why the build is slow")]));
      pi.result(isError);
      await waitFor(() => expect(f.replies()).toEqual([["spoken", undefined]]));
      expect(f.spoken()).toEqual(["I'll have the build checked."]);

      pi.stream(message(400, [{ type: "text", text: final }], "stop"));
      pi.end(message(400, [{ type: "text", text: final }], "stop"));
      await waitFor(() => expect(f.replies()).toHaveLength(2));
      expect(f.spoken()).toEqual(["I'll have the build checked.", ...later]);
      expect(f.replies()[1]).toEqual(isError ? ["spoken", undefined] : ["silent", "display-only"]);
      expect(document.body.textContent).not.toContain("[[cake:");
    },
  );
  it("stays silent after an interruption while the call goes on", async () => {
    using f = fixture({ streaming: true, drain: untilAborted });
    await f.enter();
    const pi = agent(f);
    pi.stream(message(200, [lead, call("")]));
    await waitFor(() => expect(f.spoken()).toHaveLength(1));
    act(() => f.root.conversationModeStore.interrupt());
    pi.stream(message(200, [lead, call("Find out why")]));
    pi.end(message(200, [lead, call("Find out why the build is slow")]));
    pi.result(false);
    await act(async () => {});
    expect(f.spoken()).toHaveLength(1);
    expect(f.abort).not.toHaveBeenCalled();
  });
  it("never reads a marker or a display line that the call cuts off", async () => {
    using f = fixture({ streaming: true });
    await f.enter();
    const pi = agent(f);
    for (const text of ["[[cake:di", "[[cake:display]] Only to read."])
      pi.stream(message(200, [{ type: "text", text }, call("")]));
    await act(async () => {});
    expect(f.spoken()).toEqual([]);
  });
});

describe("end-of-speech model", () => {
  /** Quiet detector frames of 256 ms until each kind of pause is over, with the usual 3 seconds. */
  const PAUSE = { finished: 4, usual: 12, unfinished: 12 };
  const composer = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
  const question = () => screen.queryByText("Not finished yet?");
  const sent = (f: ReturnType<typeof fixture>) => f.prompt.mock.calls.map(([input]) => input.text);
  const judged = (f: ReturnType<typeof fixture>) =>
    f.traced().filter((event) => event.step === "speech-end");
  /** Until a pause makes it look at everything, recognition is behind by the last word. */
  const transcribe: Client["dictation"]["transcribe"] = async ({ final, flush }) =>
    final || flush ? "Put it in the kitchen" : "Put it in the";
  /** Quiet for a pause: still open one frame before its end, and over with the last one. */
  async function expectSentAfter(f: ReturnType<typeof fixture>, frames: number) {
    for (let index = 0; index < frames - 2; index++) await f.detectorFrames(0, 1);
    await settleTranscriptFrames();
    expect(sent(f)).toEqual([]);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the kitchen"]));
  }

  it("sends a finished turn after one second, judged with its last words and the last reply", async () => {
    const model = speechEndFixture(async () => chosen("finished", 0.92));
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    expect(composer().value).toBe("Put it in the");
    expect(model.provider).not.toHaveBeenCalled();
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
    expect(model.provider.mock.calls[0]![0].state).toEqual({
      assistant: "Historical answer",
      user: "Put it in the kitchen",
    });
    await expectSentAfter(f, PAUSE.finished);
    const [event, ...others] = judged(f);
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      outcome: "sent",
      verdict: "finished",
      finished: 92,
      unsure: 8,
      unfinished: 0,
      wordsChanged: false,
    });
    expect(event).not.toHaveProperty("reason");
    expect(Schema.decodeUnknownSync(VoiceTraceEvent)(event)).toEqual(event);
    expect(JSON.stringify(f.traced())).not.toContain("kitchen");
  });

  it("holds a turn that is weakly finished when unfinished comes second", async () => {
    const model = speechEndFixture(async () => ({
      choice: "finished",
      probabilities: { finished: 0.69, unsure: 0.11, unfinished: 0.2 },
    }));
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.unfinished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    expect(sent(f)).toEqual([]);
    const [event] = judged(f);
    expect(event).toMatchObject({ outcome: "not-sent", verdict: "unfinished", finished: 69 });
    // The pause is over before the final recognition, so there is nothing to compare.
    expect(event).not.toHaveProperty("wordsChanged");
  });

  it.each([
    ["other words", "Put it in the kitchen at", true],
    ["only other punctuation", "put it in the kitchen.", false],
  ])("logs whether the final recognition has %s than were judged", async (_, last, changed) => {
    const model = speechEndFixture(async () => chosen("finished", 0.95));
    using f = fixture({
      transcribe: async ({ final }) => (final ? last : "Put it in the kitchen"),
      speechEnd: model,
    });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.finished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(sent(f)).toEqual([last]));
    expect(model.asked()).toEqual(["Put it in the kitchen"]);
    const [event] = judged(f);
    expect(event).toMatchObject({ outcome: "sent", verdict: "finished", wordsChanged: changed });
    expect(Schema.decodeUnknownSync(VoiceTraceEvent)(event)).toEqual(event);
    expect(JSON.stringify(f.traced())).not.toContain("kitchen");
  });

  it("keeps the usual pause when unsure", async () => {
    const model = speechEndFixture(async () => chosen("finished", 0.6));
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
    await expectSentAfter(f, PAUSE.usual);
    expect(question()).toBeNull();
    expect(f.playback.cue).not.toHaveBeenCalled();
    expect(judged(f)).toMatchObject([
      { outcome: "sent", verdict: "unsure", finished: 60, unsure: 40 },
    ]);
  });

  it("still uses a verdict that comes late in the pause", async () => {
    const answer = deferred<ReturnType<typeof chosen>>();
    const model = speechEndFixture(() => answer.promise);
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 8);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
    expect(sent(f)).toEqual([]);
    // Two seconds are over already, so it is sent with the verdict and not with the next sound.
    await act(async () => answer.resolve(chosen("finished", 0.9)));
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the kitchen"]));
  });

  it("forgets the verdict and cancels the question when speech goes on", async () => {
    const first = deferred<ReturnType<typeof chosen>>();
    const answers = [first.promise, Promise.resolve(chosen("unfinished", 0.1))];
    const signals: (AbortSignal | undefined)[] = [];
    const model = speechEndFixture(() => answers.shift()!);
    const judge = model.workspaces.judgeSpeechEnd;
    model.workspaces.judgeSpeechEnd = (question, options) => {
      signals.push(options?.signal);
      return judge(question, options);
    };
    let words = "Put it in the kitchen";
    using f = fixture({ transcribe: async () => words, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
    words = "Put it in the kitchen and then";
    await f.detectorFrames(0.1, 3);
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => first.resolve(chosen("finished", 0.99)));
    await f.detectorFrames(0, 1);
    await waitFor(() =>
      expect(model.asked()).toEqual(["Put it in the kitchen", "Put it in the kitchen and then"]),
    );
    await f.detectorFrames(0, 8);
    expect(sent(f)).toEqual([]);
    expect(judged(f)).toMatchObject([{ outcome: "resumed" }]);
    expect(judged(f)[0]).not.toHaveProperty("verdict");
    words = "Put it in the kitchen and then open the window";
    answers.push(Promise.resolve(chosen("finished", 0.95)));
    await f.detectorFrames(0.1, 3);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(3));
    await f.detectorFrames(0, 3);
    await waitFor(() => expect(sent(f)).toEqual([words]));
    expect(new Set(f.transcribe.mock.calls.map(([input]) => input.utteranceId)).size).toBe(1);
  });

  /** Stops in the middle of "Put it in the", until Cake waits for the rest. */
  async function startWaiting(f: ReturnType<typeof fixture>) {
    await f.enter();
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.unfinished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
  }
  /** One verdict for each pause, the last one for all that follow. */
  function waitingFixture(
    verdicts: ("unfinished" | "finished")[],
    options: Parameters<typeof fixture>[0] = {},
  ) {
    const model = speechEndFixture(async () => {
      const verdict = verdicts.length > 1 ? verdicts.shift()! : verdicts[0]!;
      return chosen(verdict, verdict === "finished" ? 0.95 : 0.02);
    });
    const heard = { words: "Put it in the" };
    const f = fixture({ transcribe: async () => heard.words, speechEnd: model, ...options });
    return { f, model, heard, [Symbol.dispose]: () => f[Symbol.dispose]() };
  }

  it("never sends an unfinished sentence by itself, and asks about it with one soft sound", async () => {
    using test = waitingFixture(["unfinished"]);
    const { f } = test;
    await f.enter();
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.unfinished - 1; index++) await f.detectorFrames(0, 1);
    await settleTranscriptFrames();
    expect(test.model.provider).toHaveBeenCalledTimes(1);
    // A normal rest shows and sounds nothing, not even a countdown to a send that will not come.
    expect(question()).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel automatic send" })).toBeNull();
    expect(f.playback.cue).not.toHaveBeenCalled();
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    for (let index = 0; index < 40; index++) await f.detectorFrames(0, 6);
    expect(sent(f)).toEqual([]);
    expect(composer().value).toBe("Put it in the");
    expect(question()).toBeTruthy();
    expect(f.playback.cue).toHaveBeenCalledTimes(1);
    expect(test.model.provider).toHaveBeenCalledTimes(1);
    expect(judged(f)).toMatchObject([
      { outcome: "not-sent", verdict: "unfinished", finished: 2, unsure: 0, unfinished: 98 },
    ]);
  });

  it("does not ask before 3 seconds when the usual pause is shorter", async () => {
    using test = waitingFixture(["unfinished"]);
    const { f } = test;
    act(() => f.root.speechInputSettingsStore.setNumber("sendPauseSeconds", 1));
    await f.enter();
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < 11; index++) await f.detectorFrames(0, 1);
    await settleTranscriptFrames();
    expect(question()).toBeNull();
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    expect(sent(f)).toEqual([]);
  });

  it("sends with Send now, and hears what follows as a new message", async () => {
    using test = waitingFixture(["unfinished", "finished"]);
    const { f } = test;
    await startWaiting(f);
    await f.user.click(screen.getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the"]));
    expect(question()).toBeNull();
    test.heard.words = "That was all.";
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.finished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the", "That was all."]));
    expect(test.model.asked()).toEqual(["Put it in the", "That was all."]);
    // The button sends the held draft, not a third stretch of speech.
    await waitFor(() =>
      expect(f.traced().filter((event) => event.step === "heard")).toMatchObject([
        { outcome: "kept", reason: "more-speech", recognized: true },
        { outcome: "sent", recognized: true },
      ]),
    );
  });

  it("adds what the user says next to the same message, and judges all of it", async () => {
    using test = waitingFixture(["unfinished", "unfinished", "finished"]);
    const { f } = test;
    await startWaiting(f);
    test.heard.words = "kitchen and";
    await f.detectorFrames(0.1, 4);
    await waitFor(() => expect(composer().value).toBe("Put it in the kitchen and"));
    expect(question()).toBeNull();
    for (let index = 0; index < PAUSE.unfinished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    expect(f.playback.cue).toHaveBeenCalledTimes(2);
    expect(sent(f)).toEqual([]);
    test.heard.words = "that's it";
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.finished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the kitchen and that's it"]));
    expect(test.model.asked()).toEqual([
      "Put it in the",
      "Put it in the kitchen and",
      "Put it in the kitchen and that's it",
    ]);
  });

  it("goes on waiting after a noise without words", async () => {
    using test = waitingFixture(["unfinished"]);
    const { f } = test;
    await startWaiting(f);
    test.heard.words = "";
    await f.detectorFrames(0.1, 4);
    expect(question()).toBeTruthy();
    // Recognition can also take back a word that it heard in the noise.
    test.heard.words = "Mm";
    await f.detectorFrames(0.1, 3);
    await waitFor(() => expect(question()).toBeNull());
    test.heard.words = "";
    for (let index = 0; index < PAUSE.usual + 2; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    expect(composer().value.trim()).toBe("Put it in the");
    expect(sent(f)).toEqual([]);
    expect(f.playback.cue).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the user sends or clears the draft by hand", async () => {
    using test = waitingFixture(["unfinished"]);
    const { f } = test;
    await startWaiting(f);
    await f.user.type(composer(), "{Enter}");
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the"]));
    expect(question()).toBeNull();
    test.heard.words = "And the lamp on";
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.unfinished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    expect(composer().value).toBe("And the lamp on");
    await f.user.clear(composer());
    expect(question()).toBeNull();
    test.heard.words = "Never mind the";
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(test.model.asked().at(-1)).toBe("Never mind the"));
    expect(sent(f)).toHaveLength(1);
  });

  it("plays no sound while the agent speaks", async () => {
    using test = waitingFixture(["unfinished"], { drain: untilAborted });
    const { f } = test;
    await f.enter();
    await f.detectorFrames(0.1, 4);
    f.publish([consumed(), assistant("An answer.", "complete")]);
    await waitFor(() => expect(f.root.conversationModeStore.speaking).toBe(true));
    for (let index = 0; index < PAUSE.unfinished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(question()).toBeTruthy());
    expect(f.playback.cue).not.toHaveBeenCalled();
  });

  const mute = (f: ReturnType<typeof fixture>, muted: boolean) =>
    f.user.click(screen.getByRole("button", { name: muted ? "Mute input" : "Unmute input" }));

  it("sends nothing after a mute in the pause, also not with a late verdict", async () => {
    const answer = deferred<ReturnType<typeof chosen>>();
    const answers = [answer.promise, Promise.resolve(chosen("finished", 0.95))];
    const model = speechEndFixture(() => answers.shift()!);
    let words = "Put it in the kitchen";
    using f = fixture({ transcribe: async () => words, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 3);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
    await mute(f, true);
    await act(async () => answer.resolve(chosen("finished", 0.99)));
    await f.detectorFrames(0, 30);
    expect(sent(f)).toEqual([]);
    expect(composer().value).toBe("Put it in the kitchen");

    // Silence and a noise after the unmute send nothing either.
    await mute(f, false);
    words = "";
    await f.detectorFrames(0.1, 2);
    await f.detectorFrames(0, 30);
    await settleTranscriptFrames();
    expect(sent(f)).toEqual([]);
    words = "and the lamp";
    await f.detectorFrames(0.1, 4);
    for (let index = 0; index < PAUSE.finished; index++) await f.detectorFrames(0, 1);
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the kitchen and the lamp"]));
    expect(model.asked()).toEqual(["Put it in the kitchen", "Put it in the kitchen and the lamp"]);
  });

  it("keeps asking while muted, without a sound of its own", async () => {
    using test = waitingFixture(["unfinished"]);
    const { f } = test;
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 6);
    await waitFor(() => expect(test.model.provider).toHaveBeenCalledTimes(1));
    await settleTranscriptFrames();
    await mute(f, true);
    expect(question()).toBeTruthy();
    expect(f.playback.cue).not.toHaveBeenCalled();
    await f.user.click(screen.getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the"]));
    expect(question()).toBeNull();
    expect(f.root.conversationModeStore.muted).toBe(true);
  });

  it("sends nothing after a mute with the model off, and goes on after it", async () => {
    let words = "Put it in the kitchen";
    using f = fixture({ transcribe: async () => words });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    // The ear cancels automatic sending once the countdown starts. Mute just before it.
    await f.detectorFrames(0, 3);
    expect(composer().value).toBe(words);
    await mute(f, true);
    await f.detectorFrames(0, 30);
    await mute(f, false);
    await f.detectorFrames(0, 30);
    expect(sent(f)).toEqual([]);
    expect(question()).toBeNull();
    words = "and the lamp";
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, PAUSE.usual);
    await waitFor(() => expect(sent(f)).toEqual(["Put it in the kitchen and the lamp"]));
  });

  it("asks nobody when it is off", async () => {
    const model = speechEndFixture(async () => chosen("finished", 1), null);
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 1);
    await expectSentAfter(f, PAUSE.usual);
    expect(model.provider).not.toHaveBeenCalled();
    expect(f.transcribe.mock.calls.some(([input]) => input.flush)).toBe(false);
    expect(judged(f)).toEqual([]);
  });

  for (const [name, message, problem] of [
    ["no credit", "402 Insufficient credits", "no-credit"],
    ["a sign-out", "401 No auth credentials found", "signed-out"],
    ["no connection", "fetch failed", "offline"],
    ["a removed model", "404 No endpoints found for fixture/judge", "model-missing"],
    ["an error", "500 Internal error", "failed"],
  ] as const)
    it(`sends after the usual pause with ${name}`, async () => {
      const model = speechEndFixture(() => Promise.reject(new Error(message)));
      using f = fixture({ transcribe, speechEnd: model });
      await f.enter();
      await f.detectorFrames(0.1, 4);
      await f.detectorFrames(0, 1);
      await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
      await expectSentAfter(f, PAUSE.usual);
      expect(judged(f)).toMatchObject([{ outcome: "sent", reason: problem }]);
      expect(screen.queryByText("End-of-speech model paused")).toBeNull();
    });

  it("sends after the usual pause when the answer does not come in time", async () => {
    const model = speechEndFixture(() => new Promise(() => {}));
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(model.provider).toHaveBeenCalledTimes(1));
    await expectSentAfter(f, PAUSE.usual);
    expect(judged(f)).toMatchObject([{ outcome: "sent", reason: "too-slow" }]);
  });

  it("sends after the usual pause when Cake's backend does not answer", async () => {
    const model = speechEndFixture(async () => chosen("finished", 1));
    const judge = vi.fn(() => Promise.reject(new Error("Connection lost")));
    using f = fixture({
      transcribe,
      speechEnd: { ...model, workspaces: { ...model.workspaces, judgeSpeechEnd: judge } },
    });
    await f.enter();
    await f.detectorFrames(0.1, 4);
    await f.detectorFrames(0, 1);
    await waitFor(() => expect(judge).toHaveBeenCalledTimes(1));
    await expectSentAfter(f, PAUSE.usual);
    expect(judged(f)).toMatchObject([{ outcome: "sent", reason: "failed" }]);
  });

  it("says once that the model is paused, and uses it again when it works", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let working = false;
    const model = speechEndFixture(() =>
      working
        ? Promise.resolve(chosen("finished", 0.9))
        : Promise.reject(new Error("402 Insufficient credits")),
    );
    using f = fixture({ transcribe, speechEnd: model });
    await f.enter();
    const turn = async (frames: number) => {
      const before = sent(f).length;
      await f.detectorFrames(0.1, 4);
      await f.detectorFrames(0, 1);
      await settleTranscriptFrames();
      await f.detectorFrames(0, frames - 1);
      await waitFor(() => expect(sent(f)).toHaveLength(before + 1));
    };
    await turn(PAUSE.usual);
    await turn(PAUSE.usual);
    expect(screen.queryByText("End-of-speech model paused")).toBeNull();
    await turn(PAUSE.usual);
    expect(await screen.findByText("End-of-speech model paused")).toBeTruthy();
    expect(screen.getByText(/Its provider has no credit left/)).toBeTruthy();
    act(() => f.root.toastStore.dismiss(f.root.toastStore.toasts[0]!.id));
    await turn(PAUSE.usual);
    expect(model.provider).toHaveBeenCalledTimes(3);
    expect(screen.queryByText("End-of-speech model paused")).toBeNull();

    working = true;
    now += 60_000;
    await turn(PAUSE.finished);
    await turn(PAUSE.finished);
    expect(model.provider).toHaveBeenCalledTimes(5);
    expect(judged(f).at(-1)).toMatchObject({ outcome: "sent", verdict: "finished" });

    working = false;
    for (let index = 0; index < 3; index++) await turn(PAUSE.usual);
    await f.user.click(await screen.findByRole("button", { name: "Open setting" }));
    expect(f.root.settingsStore).toMatchObject({
      activePage: "models",
      scrollRequest: { targetId: "speech-end-model-title" },
    });
    await waitFor(() => expect(f.root.settingsStore.speechEndModel.problem).toBe("no-credit"));
  });
});
