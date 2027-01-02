/** @vitest-environment jsdom */
import { act, cleanup, render, within } from "@testing-library/react";
import { Effect, ManagedRuntime, Stream } from "effect";
import { applySnapshot, createStore, mount } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import {
  VOICE_LEASE_MS,
  VOICE_REPORT_INTERVAL_MS,
} from "../../../src/contracts/speech/voice-mode-data";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import type { CakeIpcClientService } from "../../../src/ipc/client/CakeIpcClient";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { observeVoicePresence } from "../../../src/renderer/observers/voice-mode";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import type { Runtime } from "../../../src/renderer/runtime";
import { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import { ChatVoicePresence } from "../../../src/services/cake-chats/ChatVoicePresence";
import { speechOutputSettings } from "../../helpers/speech-output";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { liveMicrophone } from "./fixtures/live-microphone";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const PROJECT_CHAT = projectChatSessionId("/project");
const SESSION = "planning";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1";

/** Everything that was opened, closed in reverse order. */
const opened: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const close of opened.splice(0).toReversed()) close();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

/** The part of Cake that all devices share: the real record of who has voice mode. */
function startCake() {
  const runtime = ManagedRuntime.make(ChatVoicePresence.layer);
  opened.push(() => void runtime.dispose());
  const voice = runtime.runSync(ChatVoicePresence);
  return { runtime, voice, state: (sessionId: string) => runtime.runSync(voice.state(sessionId)) };
}

/** What a device has between itself and Cake. Observations come back by themselves. */
function connect({ runtime, voice }: ReturnType<typeof startCake>) {
  let connected = true;
  const observations = new Set<{ run(): () => void; stop: () => void }>();
  const observe = <Value,>(source: Stream.Stream<Value>, consume: (value: Value) => void) => {
    const observation = {
      run: () =>
        runtime.runCallback(
          Stream.runForEach(source, (value) => Effect.sync(() => consume(value))),
        ),
      stop: () => {},
    };
    if (connected) observation.stop = observation.run();
    observations.add(observation);
    return () => {
      observation.stop();
      observations.delete(observation);
    };
  };
  const reports = { sent: 0 };
  const send = async (effect: Effect.Effect<void>) => {
    if (!connected) throw new ClientError("transport", "test", "The connection was lost.", "test");
    // test-time: virtual — The fake clock of every test here drives this delay of the network.
    await runtime.runPromise(Effect.delay(effect, 20));
  };
  return {
    reports,
    set(next: boolean) {
      connected = next;
      for (const observation of observations) {
        observation.stop();
        if (next) observation.stop = observation.run();
      }
    },
    voiceMode: {
      hold: (hold, over) => observe(voice.hold(hold), over),
      report: ({ id, report }) => {
        reports.sent += 1;
        return send(voice.report(id, report));
      },
      end: ({ id, by }) => send(voice.end(id, by)),
    } satisfies Partial<Client["voiceMode"]>,
    followPresence(store: Parameters<typeof observeVoicePresence>[1]) {
      // SAFETY: the observer asks this client for nothing else.
      const client = {
        voiceMode: { observeHold: voice.observe },
      } as unknown as CakeIpcClientService;
      const runtimeOf: Pick<Runtime, "observe"> = {
        observe: (source, consume) => observe(Stream.orDie(source(client)), consume),
      };
      return observeVoicePresence(runtimeOf, store);
    },
  };
}

type DeviceName = "iPad" | "Mac";

/** Cake on one device: its own Stores, microphone and voice, with this chat open. */
async function openCake(cake: ReturnType<typeof startCake>, name: DeviceName, chatId: string) {
  const browserHost = name === "iPad";
  const user = liveMicrophone();
  const network = connect(cake);
  const connection = browserHost ? mount(createStore(ConnectionStore, {})) : undefined;
  connection?.connectionChanged(true);
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make(crypto.randomUUID()),
  );
  const spoken: string[] = [];
  const speak = async (text: string, consume: Parameters<Client["voiceMode"]["speak"]>[1]) => {
    spoken.push(text);
    await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
  };
  const fixture = createRendererStoreFixture({
    browserHost,
    connection,
    opusRecorder: user.opusRecorder,
    microphone: user.microphone,
    speechPlayback: {
      start: async () => {},
      enqueue: async () => {},
      drain: async () => {},
      stop: () => {},
    },
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: SESSION, projectPath: "/project", title: SESSION })],
    client: {
      voiceMode: {
        ...network.voiceMode,
        ...(browserHost && { ...user.voiceMode, speak, trace: async () => {} }),
      },
      ...(!browserHost && {
        dictation: user.dictation,
        speechOutput: {
          synthesize: ({ text }, consume) => speak(text, consume),
          trace: async () => {},
        },
      }),
      cakeChats: { setComposing: async () => {} },
      sessionChats: { prompt },
    },
  });
  const { root } = fixture;
  // The Store asks once what it runs on.
  const agent = vi.spyOn(navigator, "userAgent", "get");
  if (browserHost) agent.mockReturnValue(IPAD);
  const stopFollowing = network.followPresence(root.voicePresenceStore);
  agent.mockRestore();
  if (browserHost)
    root.remoteVoiceStore!.applyState({
      speech: speechOutputSettings(),
      settings: {
        enabled: true,
        tuning: {},
        interruptions: true,
        shortCommands: true,
        textProcessingMode: "raw",
      },
    });
  else root.speechSettingsStore.applySettings(speechOutputSettings());
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [CAKE_CHAT_SESSION_ID, PROJECT_CHAT].map((sessionId) => ({
      sessionId,
      title: "Chat",
    })),
  });
  const load = (sessionId: string) =>
    sessionId === SESSION
      ? root.sessionRegistry.load(sessionId, "/project")
      : root.cakeChatCollectionStore.registry.load(sessionId);
  const session = load(chatId);
  if (chatId === SESSION) {
    root.navigationStore.selectProjectSession(chatId);
    root.projectWorkbenchStore.showLoadedSession(chatId);
  } else root.navigationStore.selectCakeChat(chatId);
  applyConversationUpdate(session.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      sessionId: chatId,
      sessionFile: "/project/session.jsonl",
      parts: [],
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    },
  });
  const show = (sessionId: string) => (
    <StoreProvider store={root}>
      <Chat
        store={load(sessionId).conversationSessionStore.chatStore}
        embedded
        composerFocusEnabled={false}
      />
    </StoreProvider>
  );
  const view = render(show(chatId));
  const ui = within(view.container);
  let on = true;
  const close = () => {
    if (!on) return;
    on = false;
    stopFollowing();
    view.unmount();
    fixture[Symbol.dispose]();
  };
  opened.push(close);
  const click = async (label: string) => {
    await act(async () => ui.getByRole("button", { name: label }).click());
    await user.wait(500);
  };
  await user.wait(100);
  return {
    user,
    prompt,
    spoken,
    mode: root.conversationModeStore,
    reports: network.reports,
    draft: () => session.conversationSessionStore.chatStore.draft,
    close,
    show: (sessionId: string) => view.rerender(show(sessionId)),
    enter: () => click("Enter voice mode"),
    /** What the message box says about voice mode on another device. */
    indicator: () =>
      ui.queryByRole("status", { name: "Voice mode on another device" })?.textContent,
    end: () => click("End voice mode"),
    says: (text: string) => ui.queryByText(text) !== null,
    async type(text: string) {
      await act(async () => {
        session.conversationSessionStore.chatStore.setDraft(text);
      });
      await click("Send");
    },
    /** Without a connection, or asleep: Cake hears nothing from it, and it hears nothing. */
    reach: (reachable: boolean) =>
      act(async () => {
        user.mac.connected = reachable;
        connection?.connectionChanged(reachable);
        network.set(reachable);
        await vi.advanceTimersByTimeAsync(0);
      }),
  };
}

const chats = [
  { chat: "a Project Chat", chatId: PROJECT_CHAT },
  { chat: "Cake Chat", chatId: CAKE_CHAT_SESSION_ID },
  { chat: "a Project Session", chatId: SESSION },
];

describe("voice mode on another device", () => {
  it.each(chats)("is shown and can be ended in $chat", async ({ chatId }) => {
    const cake = startCake();
    const ipad = await openCake(cake, "iPad", chatId);
    const mac = await openCake(cake, "Mac", chatId);
    expect(mac.indicator()).toBeUndefined();
    await ipad.enter();
    expect(ipad.mode.phase).toBe("active");
    expect(ipad.indicator()).toBeUndefined();
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");

    // Typing alone ends nothing.
    await mac.type("How far are we?");
    expect(mac.prompt).toHaveBeenCalledOnce();
    expect(ipad.mode.phase).toBe("active");
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");

    await ipad.user.say("one more thing");
    await mac.end();
    expect(mac.indicator()).toBeUndefined();
    expect(ipad.mode.phase).toBe("off");
    expect(ipad.user.listening).toBe(false);
    expect(ipad.draft()).toBe("one more thing");
    expect(ipad.prompt).not.toHaveBeenCalled();
    expect(ipad.says("Voice mode was ended on your Mac.")).toBe(true);
    expect(cake.state(chatId)).toEqual({ endedAt: expect.any(Number) });
    await ipad.user.wait(2 * VOICE_LEASE_MS);
    expect(cake.state(chatId).since).toBeUndefined();

    // Ending is for that time only.
    await ipad.enter();
    expect(ipad.mode.phase).toBe("active");
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");
  });

  it("is shown on the iPad while the Mac has it, only in that chat, also after a reload", async () => {
    const cake = startCake();
    const mac = await openCake(cake, "Mac", PROJECT_CHAT);
    await mac.enter();
    let ipad = await openCake(cake, "iPad", PROJECT_CHAT);
    expect(ipad.indicator()).toBe("Voice mode is on · MacEnd");
    ipad.show(SESSION);
    expect(ipad.indicator()).toBeUndefined();
    ipad.close();
    ipad = await openCake(cake, "iPad", PROJECT_CHAT);
    expect(ipad.indicator()).toBe("Voice mode is on · MacEnd");
    await ipad.reach(false);
    await ipad.reach(true);
    expect(ipad.indicator()).toBe("Voice mode is on · MacEnd");
    await ipad.end();
    expect(mac.mode.phase).toBe("off");
    expect(mac.user.listening).toBe(false);
    expect(mac.says("Voice mode was ended on your iPad.")).toBe(true);
    expect(ipad.indicator()).toBeUndefined();
  });

  it("ends when its own page reloads, which cannot say so itself", async () => {
    const cake = startCake();
    const ipad = await openCake(cake, "iPad", PROJECT_CHAT);
    const mac = await openCake(cake, "Mac", PROJECT_CHAT);
    await ipad.enter();
    await ipad.reach(false);
    ipad.close();
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");
    // A duplicated tab has the same storage, and ends nothing.
    await openCake(cake, "iPad", PROJECT_CHAT);
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");
    const navigation = vi.spyOn(performance, "getEntriesByType");
    navigation.mockReturnValue([
      Object.create(PerformanceEntry.prototype, { type: { value: "reload" } }),
    ]);
    const reloaded = await openCake(cake, "iPad", PROJECT_CHAT);
    navigation.mockRestore();
    expect(reloaded.indicator()).toBeUndefined();
    expect(mac.indicator()).toBeUndefined();
    expect(reloaded.mode.phase).toBe("off");
  });

  it("is shown in a second window of the same Mac, and goes away when its own window ends it", async () => {
    const cake = startCake();
    const first = await openCake(cake, "Mac", PROJECT_CHAT);
    const second = await openCake(cake, "Mac", PROJECT_CHAT);
    await first.enter();
    expect(second.indicator()).toBe("Voice mode is on · Another windowEnd");
    await act(async () => first.mode.exit());
    await second.user.wait(100);
    expect(second.indicator()).toBeUndefined();
    await first.enter();
    await second.end();
    expect(first.says("Voice mode was ended in another Cake window.")).toBe(true);
    await first.enter();
    first.close();
    await second.user.wait(100);
    expect(second.indicator()).toBeUndefined();
  });

  it("can be ended while that device cannot be reached, which then learns it", async () => {
    const cake = startCake();
    const ipad = await openCake(cake, "iPad", PROJECT_CHAT);
    const mac = await openCake(cake, "Mac", PROJECT_CHAT);
    await ipad.enter();
    await ipad.user.say("keep this");
    await ipad.reach(false);
    await ipad.user.wait(5_000);
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");
    await mac.end();
    expect(mac.indicator()).toBeUndefined();
    expect(cake.state(PROJECT_CHAT).since).toBeUndefined();

    await ipad.reach(true);
    await ipad.user.wait(500);
    expect(ipad.mode.phase).toBe("off");
    expect(ipad.user.listening).toBe(false);
    expect(ipad.draft()).toBe("keep this");
    expect(ipad.says("Voice mode was ended on your Mac.")).toBe(true);
    expect(mac.indicator()).toBeUndefined();
  });

  it("ends by itself when that device is gone, and does not come back with it", async () => {
    const cake = startCake();
    const ipad = await openCake(cake, "iPad", PROJECT_CHAT);
    const mac = await openCake(cake, "Mac", PROJECT_CHAT);
    await ipad.enter();
    // As long as it reports, voice mode can last.
    const before = ipad.reports.sent;
    await ipad.user.wait(2 * VOICE_LEASE_MS);
    expect(ipad.reports.sent - before).toBe((2 * VOICE_LEASE_MS) / VOICE_REPORT_INTERVAL_MS);
    expect(mac.indicator()).toBe("Voice mode is on · iPadEnd");
    await ipad.reach(false);
    await ipad.user.wait(VOICE_LEASE_MS + 15_000);
    expect(mac.indicator()).toBeUndefined();
    expect(cake.state(PROJECT_CHAT)).toEqual({ endedAt: expect.any(Number) });
    await ipad.reach(true);
    await ipad.user.wait(20_000);
    expect(ipad.mode.phase).toBe("off");
    expect(ipad.says("Voice mode ended because this device had no contact with Cake.")).toBe(true);
    expect(mac.indicator()).toBeUndefined();
  });

  it("does not come back with a device that slept while Cake restarted", async () => {
    const ipad = await openCake(startCake(), "iPad", PROJECT_CHAT);
    await ipad.enter();
    await ipad.reach(false);
    // Its timers stood still, and Cake no longer knows that it had voice mode.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await ipad.user.wait(15_000);
    expect(ipad.mode.phase).toBe("off");
    expect(ipad.user.listening).toBe(false);
  });
});
