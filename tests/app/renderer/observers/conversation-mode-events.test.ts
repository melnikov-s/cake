/** @vitest-environment jsdom */
import { it } from "@effect/vitest";
import { speechOutputSettings } from "../../../helpers/speech-output";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Deferred, Effect, Queue } from "effect";
import { createElement } from "react";
import { afterEach, describe, expect, vi } from "vitest";
import { detectFixtureSpeech } from "../../../helpers/speech-detection";
import { TurnId } from "../../../../src/contracts/conversations/conversation-data";
import type { CakeEvent } from "../../../../src/contracts/application/cake-rpc-contract";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../../src/renderer/client/Client";
import { Chat } from "../../../../src/renderer/components/chat";
import type { Microphone } from "../../../../src/renderer/dictation/microphone";
import { observeApplicationEvents } from "../../../../src/renderer/observers/application-events";
import { applyConversationUpdate } from "../../../../src/renderer/reducers/ConversationReducer";
import type { SpeechPlayback } from "../../../../src/renderer/speech/playback";
import { ClientEvents } from "../../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../../src/services/clients/ClientEventsLive";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";
import { observerClient, observerRuntime } from "./observer-test-runtime";

/** Only the transport and audio/provider boundaries are replaced. Event routing,
 * application observer, shared Chat and the entire Root/Model/Store tree are real. */
async function workflow(events: ClientEvents["Service"], initialDraft = "") {
  const released = Effect.runSync(Queue.unbounded<void>());
  const recognitionStarted = Effect.runSync(Queue.unbounded<AbortSignal | undefined>());
  const synthesisStarted = Effect.runSync(Queue.unbounded<AbortSignal | undefined>());
  const recognitionDone = Effect.runSync(Deferred.make<void>());
  const synthesisDone = Effect.runSync(Deferred.make<void>());
  let audio: ((samples: Float32Array) => void) | undefined;
  let lateAudio: Parameters<Client["speechOutput"]["synthesize"]>[1] | undefined;
  const stopCapture = vi.fn();
  const microphone: Microphone = {
    open: vi.fn(async (onAudio) => {
      audio = onAudio;
      return { stop: stopCapture, finish: async () => {}, discardPending: async () => {} };
    }),
    devices: async () => [],
  };
  const playback: SpeechPlayback = {
    start: vi.fn(async () => {}),
    enqueue: vi.fn(async () => {}),
    drain: vi.fn(async () => {}),
    stop: vi.fn(),
  };
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const abort = vi.fn<Client["sessionChats"]["abort"]>(async () => {});
  const transcribeWords = vi.fn<Client["dictation"]["transcribeWords"]>(
    async (_request, options) => {
      Queue.offerUnsafe(recognitionStarted, options?.signal);
      await Effect.runPromise(Deferred.await(recognitionDone));
      return { text: "Late recognized words" };
    },
  );
  const synthesize = vi.fn<Client["speechOutput"]["synthesize"]>(
    async (_request, consume, options) => {
      lateAudio = consume;
      await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
      Queue.offerUnsafe(synthesisStarted, options?.signal);
      await Effect.runPromise(Deferred.await(synthesisDone));
    },
  );
  const release = vi.fn(async () => {
    Queue.offerUnsafe(released, undefined);
  });
  const fixture = createRendererStoreFixture({
    microphone,
    speechPlayback: playback,
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId: "one", projectPath: "/project" })],
    client: {
      dictation: {
        prepare: async () => {},
        listVoices: async () => ({ voices: [], selection: null }),
        release,
        transcribeWords,
        detectSpeech: detectFixtureSpeech,
      },
      speechOutput: { synthesize },
      sessionChats: { prompt, abort },
    },
  });
  const { root } = fixture;
  root.speechSettingsStore.applySettings(speechOutputSettings());
  const session = root.sessionRegistry.load("one", "/project");
  session.conversationSessionStore.composerStore.draftStore.setText(initialDraft);
  root.navigationStore.selectProjectSession("one");
  root.projectWorkbenchStore.showLoadedSession("one");
  let revision = 0;
  const publish = (parts: UiPart[]) =>
    act(() =>
      applyConversationUpdate(session.model, {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: {
          sessionId: "one",
          sessionFile: "/project/one.jsonl",
          parts,
          models: [],
          thinkingLevel: "off",
          availableThinkingLevels: ["off"],
          streaming: true,
          diagnostics: [],
          commands: [],
          compatibility: { resources: [], diagnostics: [] },
          extensionUi: { statuses: [] },
          tree: [],
        },
      }),
    );
  publish([]);
  const view = render(
    createElement(Chat, {
      store: session.conversationSessionStore.chatStore,
      embedded: true,
      composerFocusEnabled: false,
    }),
  );
  const user = userEvent.setup();
  const runtime = observerRuntime(
    observerClient({
      events: { application: () => events.application(1) },
    }),
  );
  const consumed = runtime.consumed;
  const cancel = observeApplicationEvents(runtime, root);
  expect(await Effect.runPromise(Queue.take(consumed))).toEqual({
    type: "renderer-events-ready",
    channel: "application",
  });
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancel();
    view.unmount();
    fixture[Symbol.dispose]();
    Deferred.doneUnsafe(recognitionDone, Effect.void);
    Deferred.doneUnsafe(synthesisDone, Effect.void);
  };
  return {
    root,
    playback,
    prompt,
    abort,
    stopCapture,
    release,
    transcribeWords,
    synthesize,
    publish,
    recognitionStarted,
    synthesisStarted,
    released,
    async enter() {
      await user.click(screen.getByRole("button", { name: "Enter voice mode" }));
      expect(root.conversationModeStore.phase).toBe("active");
      // Enter's mutual-exclusion intent first releases Dictation. Observe only the
      // subsequent conversation resources in these assertions.
      for (let i = 0; i < release.mock.calls.length; i++)
        await Effect.runPromise(Queue.take(released));
      release.mockClear();
    },
    async frames(value: number, count: number) {
      await act(async () => {
        for (let i = 0; i < count; i++) audio?.(new Float32Array(1600).fill(value));
      });
    },
    async dispatch(event: CakeEvent) {
      expect(events.sendTo(1, event)).toBe(true);
      await act(async () => {
        expect(await Effect.runPromise(Queue.take(consumed))).toEqual(event);
      });
    },
    async settleLate() {
      await act(async () => {
        Deferred.doneUnsafe(recognitionDone, Effect.void);
        Deferred.doneUnsafe(synthesisDone, Effect.void);
        await lateAudio?.({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
      });
    },
    async stopObservation() {
      cancel();
      await runtime.dispose();
    },
    dispose,
    [Symbol.dispose]: dispose,
  };
}

afterEach(cleanup);

describe("conversation-mode native application events", () => {
  it.effect(
    "screen_lock_stops_audio_keeps_the_last_words_unsent_and_releases_resources_without_cancelling_pi",
    () =>
      Effect.gen(function* () {
        const events = yield* ClientEvents;
        yield* Effect.promise(async () => {
          using f = await workflow(events, "Unsubmitted draft");
          await f.enter();
          await f.frames(0.1, 8);
          const recognition = await Effect.runPromise(Queue.take(f.recognitionStarted));
          await f.frames(0, 10);
          f.publish([
            {
              id: "consumed",
              entryId: "consumed",
              kind: "text",
              role: "user",
              text: "Typed request",
              status: "complete",
            },
            {
              id: "reply",
              renderKey: "reply",
              kind: "text",
              role: "assistant",
              text: "A live spoken reply. ",
              status: "streaming",
            },
          ]);
          const synthesis = await Effect.runPromise(Queue.take(f.synthesisStarted));
          expect(recognition?.aborted).toBe(false);
          expect(synthesis?.aborted).toBe(false);
          expect(f.playback.enqueue).toHaveBeenCalledTimes(1);
          const stops = vi.mocked(f.playback.stop).mock.calls.length;
          await f.dispatch({ type: "voice-stop-requested", cause: "screen-locked" });
          expect(screen.getByRole("button", { name: "Enter voice mode" })).toBeDefined();
          expect(f.root.conversationModeStore.phase).toBe("off");
          expect(screen.getByText("Voice mode ended because the screen was locked.")).toBeDefined();
          expect(f.stopCapture).toHaveBeenCalledTimes(1);
          expect(f.playback.stop).toHaveBeenCalledTimes(stops + 1);
          // In-flight inference drains on the Store lifetime signal so exiting
          // voice mode does not kill the shared warm recognizer, which still has
          // to hear the last words before it is released.
          expect(recognition?.aborted).toBe(false);
          expect(synthesis?.aborted).toBe(true);
          expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty(
            "value",
            "Unsubmitted draft",
          );
          expect(f.release).not.toHaveBeenCalled();
          await f.settleLate();
          await act(async () => {
            await Effect.runPromise(Queue.take(f.released));
          });
          expect(f.release).toHaveBeenCalledTimes(1);
          await f.frames(0.1, 12);
          expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty(
            "value",
            "Unsubmitted draft Late recognized words",
          );
          expect(f.root.conversationModeStore.transcript).toBe("");
          expect(f.transcribeWords).toHaveBeenCalledTimes(2);
          expect(f.transcribeWords.mock.calls[1]![0].final).toBe(true);
          expect(f.playback.enqueue).toHaveBeenCalledTimes(1);
          expect(f.prompt).not.toHaveBeenCalled();
          expect(f.abort).not.toHaveBeenCalled();
          expect(f.root.conversationModeStore.phase).toBe("off");
          f.dispose();
          expect(recognition?.aborted).toBe(true);
        });
      }).pipe(Effect.provide(ClientEventsLive)),
  );
  it.effect("other_application_events_do_not_exit_conversation_mode", () =>
    Effect.gen(function* () {
      const events = yield* ClientEvents;
      yield* Effect.promise(async () => {
        using f = await workflow(events);
        await f.enter();
        const stops = vi.mocked(f.playback.stop).mock.calls.length;
        await f.dispatch({
          type: "application-hotkey-input",
          key: "Shift",
          code: "ShiftLeft",
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
          repeat: false,
          isComposing: false,
        });
        expect(f.root.conversationModeStore.phase).toBe("active");
        expect(screen.getByRole("button", { name: "Exit voice mode" })).toBeDefined();
        expect(f.stopCapture).not.toHaveBeenCalled();
        expect(f.playback.stop).toHaveBeenCalledTimes(stops);
        expect(f.release).not.toHaveBeenCalled();
        await f.dispatch({ type: "voice-stop-requested", cause: "screen-locked" });
        expect(f.root.conversationModeStore.phase).toBe("off");
        await Effect.runPromise(Queue.take(f.released));
        expect(f.release).toHaveBeenCalledTimes(1);
        expect(f.abort).not.toHaveBeenCalled();
      });
    }).pipe(Effect.provide(ClientEventsLive)),
  );
  it.effect("cancelled_event_observation_does_not_reenter_or_mutate_disposed_mode", () =>
    Effect.gen(function* () {
      const events = yield* ClientEvents;
      yield* Effect.promise(async () => {
        using first = await workflow(events);
        await first.enter();
        await first.stopObservation();
        expect(events.sendTo(1, { type: "voice-stop-requested", cause: "screen-locked" })).toBe(
          false,
        );
        expect(first.root.conversationModeStore.phase).toBe("active");
        const mode = first.root.conversationModeStore;
        first.dispose();
        await Effect.runPromise(Queue.take(first.released));
        const stopped = {
          phase: mode.phase,
          sessionId: mode.sessionId,
          listening: mode.listening,
          speaking: mode.speaking,
        };
        expect(stopped).toEqual({
          phase: "off",
          sessionId: undefined,
          listening: false,
          speaking: false,
        });
        using reconnected = await workflow(events);
        await reconnected.enter();
        await reconnected.dispatch({ type: "voice-stop-requested", cause: "screen-locked" });
        expect(reconnected.root.conversationModeStore.phase).toBe("off");
        await reconnected.settleLate();
        await first.frames(0.1, 12);
        expect({
          phase: mode.phase,
          sessionId: mode.sessionId,
          listening: mode.listening,
          speaking: mode.speaking,
        }).toEqual(stopped);
        expect(first.stopCapture).toHaveBeenCalledTimes(1);
        expect(first.release).toHaveBeenCalledTimes(1);
        expect(first.prompt).not.toHaveBeenCalled();
        expect(first.abort).not.toHaveBeenCalled();
      });
    }).pipe(Effect.provide(ClientEventsLive)),
  );
});
