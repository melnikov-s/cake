/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { createStore, mount, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { ExtensionRequestDialog } from "../../../src/renderer/components/extension-request-dialog";
import type {
  OpusRecorder,
  OpusRecorderEvents,
} from "../../../src/renderer/dictation/opus-recorder";
import { projectTranscriptBehaviorFor } from "../../../src/renderer/lib/project-transcript-behavior";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import { RootStore } from "../../../src/renderer/stores/RootStore";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { dictatedForms, interviewForm, sentBy } from "./fixtures/dictated-forms";
import { listeningMac, refused } from "./fixtures/listening-mac";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const FIRST = "first-session";
const OTHER = "other-session";
const lost = () => new ClientError("transport", "test", "The connection was lost.", "test");
const settle = () => act(async () => {});

/** The Mac. Everything that the microphone hears is speech, unless `quiet` names the packet. */
function fakeMac(connection: ConnectionStore) {
  const state = {
    text: "hello from the phone",
    /** What a stretch says that begins at this packet, if not `text`. */
    said: undefined as ((from: number) => string) | undefined,
    /** Packets with nobody's voice, by their number in the recording. */
    quiet: (_packet: number) => false,
    /** Holds back the last words of each stretch. */
    finishing: undefined as Promise<void> | undefined,
    failFinish: undefined as Error | undefined,
    /** How many packets each of those covered, and where they begin in the recording. */
    stretches: [] as { from: number; packets: number }[],
    reports: [] as Parameters<Client["recordedDictation"]["report"]>[0]["report"][],
  };
  const numberOf = (packet: Uint8Array) => packet[1]! * 256 + packet[2]!;
  const mac = listeningMac({
    speech: (packet) => !state.quiet(numberOf(packet)),
    reached: () => {
      if (!connection.connected) throw lost();
    },
    recognize: async (packets, { final }) => {
      const from = numberOf(packets[0]!);
      const text = state.said?.(from) ?? state.text;
      if (!final) return { text };
      await state.finishing;
      if (state.failFinish) throw state.failFinish;
      state.stretches.push({ from, packets: packets.length });
      return { text };
    },
  });
  return Object.assign(state, {
    mac,
    report: vi.fn<Client["recordedDictation"]["report"]>(
      async ({ report }) => void state.reports.push(report),
    ),
  });
}

/** The microphone and the compression of the browser, which jsdom does not have. */
function fakeRecorder() {
  let heard = 0;
  const starts: { events: OpusRecorderEvents; stop: ReturnType<typeof vi.fn> }[] = [];
  const recorder = {
    starts,
    unsupported: undefined as string | undefined,
    refusal: undefined as Error | undefined,
    opening: undefined as Promise<void> | undefined,
    problem: () => recorder.unsupported,
    start: vi.fn<OpusRecorder["start"]>(async (events, signal) => {
      if (recorder.refusal) throw recorder.refusal;
      const stop = vi.fn(async () => {});
      signal.addEventListener("abort", () => void stop());
      starts.push({ events, stop });
      await recorder.opening;
      return { stop, pause: vi.fn(), resume: vi.fn() };
    }),
    speak: (packets: number) =>
      act(async () => {
        const { events } = starts.at(-1)!;
        for (let index = 0; index < packets; index++, heard++)
          events.packet(new Uint8Array([0x48, heard >> 8, heard & 255]), performance.now());
        events.level(0.6);
      }),
    interrupt: (message: string) => act(async () => starts.at(-1)!.events.interrupted(message)),
  };
  return recorder;
}

function openPhone(
  options: {
    snapshot?: StoreSnapshot;
    problem?: string | null;
    parts?: UiPart[];
    client?: TestClientOverrides;
  } = {},
) {
  const connection = mount(createStore(ConnectionStore, {}));
  connection.connectionChanged(true);
  const mac = fakeMac(connection);
  const recorder = fakeRecorder();
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [FIRST, OTHER].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project" }),
    ),
    snapshot: options.snapshot,
    connection,
    browserHost: true,
    opusRecorder: recorder,
    client: {
      ...options.client,
      recordedDictation: { report: mac.report },
      voiceMode: mac.mac,
      sessionChats: { prompt, ...options.client?.sessionChats },
      projectSessions: { open: async () => undefined, ...options.client?.projectSessions },
      electron: { setFullscreenSurfaceOpen: async () => undefined },
    },
  });
  const { root } = fixture;
  if (options.problem !== null)
    root.recordedDictationStore!.applyAvailability(
      options.problem ? { problem: options.problem } : {},
    );
  const load = (sessionId: string) => {
    const session = root.sessionRegistry.load(sessionId, "/project");
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        sessionId,
        sessionFile: `/project/${sessionId}.jsonl`,
        parts: options.parts ?? [],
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
    root.navigationStore.selectProjectSession(sessionId);
    root.projectWorkbenchStore.showLoadedSession(sessionId);
    return session.conversationSessionStore.chatStore;
  };
  const surface = (sessionId: string) => (
    <StoreProvider store={root}>
      <Chat
        store={load(sessionId)}
        embedded
        composerFocusEnabled={false}
        transcriptBehavior={projectTranscriptBehaviorFor(
          root,
          root.sessionRegistry.findSession(sessionId)!,
        )}
      />
    </StoreProvider>
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const view = render(surface(FIRST));
  const user = userEvent.setup();
  const tap = (name: string) => user.click(screen.getByRole("button", { name }));
  const overlays: ReturnType<typeof render>[] = [];
  return {
    root,
    user,
    tap,
    /** Shows a part of the app that is not in the chat. */
    overlay: (element: ReactElement) =>
      void overlays.push(render(<StoreProvider store={root}>{element}</StoreProvider>)),
    mac,
    recorder,
    prompt,
    connection,
    show: (sessionId: string) => view.rerender(surface(sessionId)),
    connect: (connected: boolean) => act(async () => connection.connectionChanged(connected)),
    [Symbol.dispose]() {
      for (const overlay of overlays) overlay.unmount();
      view.unmount();
      fixture[Symbol.dispose]();
      connection[Symbol.dispose]();
      vi.unstubAllGlobals();
    },
  };
}
const message = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
const DONE = "Add text to message";
const SEND = "Transcribe and send";
afterEach(cleanup);

it("offers manual insertion for a model's question but never sign-in or secret fields", async () => {
  using phone = openPhone();
  const dialog = render(
    <StoreProvider store={phone.root}>
      <ExtensionRequestDialog />
    </StoreProvider>,
  );
  const ask = (kind: "secret" | "text", sessionId = FIRST) =>
    act(() => {
      phone.root.extensionUiStore.request = {
        operationId: "operation",
        uiRequestId: sessionId + ":" + kind,
        sessionId,
        kind,
        title: "Answer",
        message: "",
      };
    });
  const microphone = () =>
    within(screen.getByRole("alertdialog")).queryByRole("button", { name: "Dictate" });
  ask("secret");
  expect(microphone()).toBeNull();
  ask("text", "provider-settings:1:operation");
  expect(microphone()).toBeNull();
  ask("text");
  const field = screen.getByLabelText<HTMLInputElement>("Answer", { selector: "input" });
  await phone.user.click(field);
  expect(phone.recorder.start).not.toHaveBeenCalled();
  await phone.user.click(microphone()!);
  await phone.recorder.speak(60);
  expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  await phone.tap("Insert text");
  await settle();
  expect(field.value).toBe(phone.mac.text);
  expect(phone.prompt).not.toHaveBeenCalled();
  await phone.user.click(microphone()!);
  ask("secret");
  expect(phone.recorder.starts.at(-1)!.stop).toHaveBeenCalled();
  expect(microphone()).toBeNull();
  dialog.unmount();
});

it.each([
  { name: "cleans up", utility: true, fails: false, text: "Hello, from the phone." },
  { name: "keeps what was said if the clean-up fails", utility: true, fails: true },
  { name: "adds plain words with Recognition", utility: false, fails: false },
])("follows Text processing outside the chat: $name", async ({ utility, fails, text }) => {
  const postProcessDictation = vi.fn(async () => {
    if (fails) throw new Error("No model");
    return "Hello, from the phone.";
  });
  using phone = openPhone({ client: { workspaces: { postProcessDictation } } });
  act(() =>
    phone.root.remoteVoiceStore!.applyState({
      settings: {
        enabled: true,
        tuning: {},
        interruptions: false,
        shortCommands: true,
        textProcessingMode: utility ? "utility" : "raw",
      },
    }),
  );
  // A chat message is cleaned up when it is sent, if the user wants that.
  await phone.tap("Dictate");
  await phone.recorder.speak(60);
  await phone.tap(DONE);
  await settle();
  expect(message().value).toBe(phone.mac.text);
  expect(postProcessDictation).not.toHaveBeenCalled();

  phone.overlay(interviewForm(phone.root, FIRST, [{ id: "why", label: "Why", type: "textarea" }]));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Why");
  const form = within(screen.getByRole("form", { name: "Interview" }));
  await phone.user.click(form.getByRole("button", { name: "Dictate" }));
  await phone.recorder.speak(60);
  await phone.tap("Insert text");
  await settle();
  expect(field.value).toBe(text ?? phone.mac.text);
  expect(postProcessDictation).toHaveBeenCalledTimes(utility ? 1 : 0);
});

it("records only after the button, uploads while talking, and adds the text to the draft on Done", async () => {
  using phone = openPhone();
  await phone.user.click(message());
  await phone.user.keyboard("Note:");
  expect(phone.recorder.start).not.toHaveBeenCalled();

  await phone.tap("Dictate");
  expect(phone.recorder.start).toHaveBeenCalledOnce();
  // The open keyboard would cover the chat.
  expect(document.activeElement).not.toBe(message());
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

  await phone.recorder.speak(250);
  await settle();
  // Every whole frame of the detector is there. The rest waits for more.
  expect([...phone.mac.mac.sounds.values()][0]!.packets.length).toBeGreaterThan(240);
  expect(screen.getByRole("timer").textContent).toBe("0:05");
  await phone.recorder.speak(30);

  await phone.tap(DONE);
  await settle();
  expect(message().value).toBe("Note: hello from the phone");
  expect(document.activeElement).not.toBe(message());
  expect(phone.recorder.starts[0]!.stop).toHaveBeenCalled();
  expect(phone.prompt).not.toHaveBeenCalled();
  expect(phone.mac.reports).toEqual([
    expect.objectContaining({ outcome: "inserted", recordedMs: 5_600, reconnects: 0, failures: 0 }),
  ]);
  expect(JSON.stringify(phone.mac.reports)).not.toContain("hello");
  // Back at the left of the toolbar. Send is alone at the right.
  const buttons = within(document.querySelector('[data-slot="composer-toolbar"]')!).getAllByRole(
    "button",
  );
  expect(buttons[0]!.ariaLabel ?? buttons[0]!.getAttribute("aria-label")).toBe("Dictate");
  expect(buttons.at(-1)!.getAttribute("aria-label")).toBe("Send");
});

it("sends the draft, its attachments and the words on Send", async () => {
  using phone = openPhone();
  await phone.user.type(message(), "Look at this. ");
  const { draftStore } =
    phone.root.sessionRegistry.findSession(FIRST)!.conversationSessionStore.composerStore;
  act(() => {
    draftStore.attachments.push({ kind: "file", name: "notes.txt", path: "/project/notes.txt" });
  });
  await phone.tap("Dictate");
  await phone.recorder.speak(120);
  await phone.tap(SEND);
  await settle();
  expect(phone.prompt).toHaveBeenCalledOnce();
  expect(phone.prompt.mock.calls[0]![0]).toMatchObject({
    sessionId: FIRST,
    text: "Look at this. hello from the phone",
    attachments: [{ kind: "file", name: "notes.txt" }],
  });
  expect(message().value).toBe("");
  expect(phone.mac.reports[0]).toMatchObject({ outcome: "sent" });
});

it("keeps the words in the message box when the message cannot be sent", async () => {
  using phone = openPhone();
  phone.prompt.mockRejectedValue(new ClientError("rejected", "test", "No", "test"));
  await phone.tap("Dictate");
  await phone.recorder.speak(30);
  await phone.tap(SEND);
  await settle();
  expect(message().value).toBe("hello from the phone");
  expect(phone.root.toastStore.toasts.map(({ title }) => title)).toContain(
    "Dictated message not sent",
  );
});

it("cancels without changing the draft, also while transcribing", async () => {
  using phone = openPhone();
  await phone.user.type(message(), "Draft");
  await phone.tap("Dictate");
  await phone.recorder.speak(150);
  await phone.tap("Cancel dictation");
  await settle();
  expect(phone.recorder.starts[0]!.stop).toHaveBeenCalled();
  expect(phone.mac.stretches).toEqual([]);

  const answer = Promise.withResolvers<void>();
  phone.mac.finishing = answer.promise;
  await phone.tap("Dictate");
  await phone.recorder.speak(30);
  await phone.tap(SEND);
  await settle();
  await phone.tap("Cancel dictation");
  answer.resolve();
  await settle();
  expect(message().value).toBe("Draft");
  expect(phone.prompt).not.toHaveBeenCalled();
  expect(phone.mac.reports.map(({ outcome }) => outcome)).toEqual(["cancelled", "cancelled"]);
});

it("sends nothing when no speech was recognized, even with a draft", async () => {
  using phone = openPhone();
  phone.mac.text = "  ";
  await phone.user.type(message(), "Draft");
  await phone.tap("Dictate");
  await phone.recorder.speak(60);
  await phone.tap(SEND);
  await settle();
  expect(phone.prompt).not.toHaveBeenCalled();
  expect(message().value).toBe("Draft");
  expect(screen.getByText("No speech was heard. Nothing was sent.")).toBeTruthy();
  await phone.tap("Dismiss");
  expect(screen.queryByText(/No speech was heard/)).toBeNull();
});

it("keeps a recording with the chat it started in", async () => {
  using phone = openPhone();
  const answer = Promise.withResolvers<void>();
  phone.mac.finishing = answer.promise;
  await phone.tap("Dictate");
  await phone.recorder.speak(30);

  phone.show(OTHER);
  await phone.user.type(message(), "Other draft");
  expect(screen.queryByRole("group", { name: "Dictation" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
  // The microphone still belongs to the first chat, and more speech goes there.
  await phone.recorder.speak(30);
  await phone.tap("Go to the chat you are dictating in");
  await waitFor(() => expect(phone.root.appShellStore.activeConversation?.sessionId).toBe(FIRST));

  phone.show(FIRST);
  await phone.tap(SEND);
  phone.show(OTHER);
  answer.resolve();
  await settle();
  expect(phone.prompt).toHaveBeenCalledOnce();
  expect(phone.prompt.mock.calls[0]![0]).toMatchObject({
    sessionId: FIRST,
    text: "hello from the phone",
  });
  expect(message().value).toBe("Other draft");
});

it("keeps recording without a connection and sends the missing part after it", async () => {
  using phone = openPhone();
  await phone.tap("Dictate");
  await phone.recorder.speak(100);
  await settle();
  await phone.connect(false);
  expect(screen.getByText("Not connected. Still recording on this device.")).toBeTruthy();
  await phone.recorder.speak(300);
  await phone.tap(DONE);
  expect(screen.getByText("Waiting for the connection…")).toBeTruthy();
  expect(message().value).toBe("");

  // Cake restarted in the meantime and forgot the first part.
  phone.mac.mac.sounds.clear();
  await phone.connect(true);
  await waitFor(() => expect(message().value).toBe("hello from the phone"));
  expect(phone.mac.stretches).toEqual([{ from: 0, packets: 400 }]);
  expect(phone.mac.reports[0]!.reconnects).toBeGreaterThan(0);
});

/** Talks for eight seconds and then is quiet for two, over and over. */
const TURN = 500;
const turns = (phone: ReturnType<typeof openPhone>) => {
  phone.mac.quiet = (packet) => packet % TURN >= 400;
  phone.mac.said = (from) => `(${Math.round(from / TURN) + 1})`;
};
const counted = (count: number) =>
  Array.from({ length: count }, (_, index) => `(${index + 1})`).join(" ");

it("sends minutes that were recorded offline no faster than the Mac reads them", async () => {
  using phone = openPhone();
  turns(phone);
  await phone.connect(false);
  await phone.tap("Dictate");
  for (let minute = 0; minute < 5; minute++) await phone.recorder.speak(3_000);
  await phone.tap(DONE);
  expect(phone.mac.mac.listen).not.toHaveBeenCalled();
  await phone.connect(true);
  // It keeps one minute, and refuses words from sound that it dropped.
  await waitFor(() => expect(message().value).toBe(counted(30)));
  expect(phone.mac.reports[0]).toMatchObject({ outcome: "inserted", failures: 0 });
});

it("loses no word of a long recording when Cake on the Mac restarts in the middle", async () => {
  using phone = openPhone();
  turns(phone);
  await phone.tap("Dictate");
  await phone.recorder.speak(4 * TURN + 100);
  await waitFor(() => expect(phone.mac.stretches).toHaveLength(4));
  phone.mac.mac.sounds.clear();
  await phone.recorder.speak(2 * TURN - 100);
  await phone.tap(DONE);
  await waitFor(() => expect(message().value).toBe(counted(6)));
});

it("cuts where nobody takes a breath before the Mac would forget the beginning", async () => {
  using phone = openPhone();
  phone.mac.said = (from) => (from ? "and the rest" : "a long speech");
  await phone.tap("Dictate");
  for (let part = 0; part < 12; part++) await phone.recorder.speak(250);
  await phone.tap(DONE);
  await waitFor(() => expect(message().value).toBe("a long speech and the rest"));
  const [first, second] = phone.mac.stretches;
  expect(first!.packets * 20).toBeLessThan(50_000);
  // Nothing between them is lost.
  expect(second!.from).toBeLessThanOrEqual(first!.packets);
});

it("recognizes nothing in a recording without speech", async () => {
  using phone = openPhone();
  phone.mac.quiet = () => true;
  await phone.tap("Dictate");
  await phone.recorder.speak(300);
  await phone.tap(SEND);
  await settle();
  expect(screen.getByText("No speech was heard. Nothing was sent.")).toBeTruthy();
  expect(phone.mac.mac.recognize).not.toHaveBeenCalled();
});

it("hears a recording again when the user changes who is allowed", async () => {
  using phone = openPhone();
  turns(phone);
  phone.mac.mac.voices = "everyone at the table";
  await phone.tap("Dictate");
  await phone.recorder.speak(2 * TURN);
  await waitFor(() => expect(phone.mac.stretches).toHaveLength(2));
  phone.mac.mac.voices = "only me";
  phone.mac.said = (from) => `mine ${Math.round(from / TURN) + 1}`;
  await phone.recorder.speak(TURN);
  await phone.tap(DONE);
  await waitFor(() => expect(message().value).toBe("mine 1 mine 2 mine 3"));
});

it("asks again when the connection is lost while the Mac transcribes", async () => {
  using phone = openPhone();
  const answer = Promise.withResolvers<void>();
  phone.mac.finishing = answer.promise;
  await phone.tap("Dictate");
  await phone.recorder.speak(30);
  await phone.tap(SEND);
  await settle();
  await phone.connect(false);
  answer.resolve();
  await settle();
  expect(phone.prompt).not.toHaveBeenCalled();
  await phone.connect(true);
  await waitFor(() => expect(phone.prompt).toHaveBeenCalledOnce());
});

it("says that the model loads only when the Mac says so, and delivers the text afterwards", async () => {
  using phone = openPhone();
  const text = Promise.withResolvers<void>();
  phone.mac.mac.loading = new Promise(() => {});
  phone.mac.finishing = text.promise;
  await phone.tap("Dictate");
  await phone.recorder.speak(30);
  expect(screen.getByRole("group", { name: "Dictation" }).dataset.phase).toBe("recording");
  await phone.tap(DONE);
  expect(await screen.findByText("Loading the speech model…")).toBeTruthy();
  expect(screen.getByText(/can take a minute/)).toBeTruthy();
  // Asking again and again carries no sound, until the Mac can take it.
  const asked = phone.mac.mac.listen.mock.calls.map(([{ packets }]) => packets);
  expect(asked.slice(-2)).toEqual(["", ""]);
  phone.mac.mac.loading = undefined;
  expect(await screen.findByText("Transcribing…")).toBeTruthy();
  expect(screen.queryByText(/can take a minute/)).toBeNull();
  await act(async () => text.resolve());
  await waitFor(() => expect(message().value).toBe("hello from the phone"));
  expect(phone.mac.stretches).toEqual([{ from: 0, packets: 30 }]);
});

it("says when the Mac does not answer, ends the wait and tries again with the same audio", async () => {
  using phone = openPhone();
  phone.mac.finishing = new Promise(() => {});
  await phone.tap("Dictate");
  await phone.recorder.speak(60);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const pass = (seconds: number) =>
      act(async () => void (await vi.advanceTimersByTimeAsync(seconds * 1_000)));
    await phone.tap(DONE);
    await pass(5);
    expect(screen.getByText("Transcribing…")).toBeTruthy();
    await pass(2);
    expect(screen.getByText("Waiting for your Mac…")).toBeTruthy();
    // Without a connection the page waits for it instead, however long that takes.
    await phone.connect(false);
    await pass(120);
    expect(screen.getByText("Waiting for the connection…")).toBeTruthy();
    await phone.connect(true);
    await pass(40);
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(
      "Cake on your Mac did not answer. Your recording is kept.",
    );
    expect(vi.getTimerCount()).toBe(0);

    phone.mac.finishing = undefined;
    await phone.tap("Try again");
    await settle();
    expect(message().value).toBe("hello from the phone");
    expect(phone.mac.stretches).toEqual([{ from: 0, packets: 60 }]);
    expect(phone.mac.reports[0]).toMatchObject({ outcome: "inserted", failures: 1 });
  } finally {
    vi.useRealTimers();
  }
});

it("reports what a cancelled wait was for", async () => {
  using phone = openPhone();
  phone.mac.mac.loading = new Promise(() => {});
  await phone.tap("Dictate");
  await phone.recorder.speak(60);
  await phone.tap(SEND);
  await screen.findByText("Loading the speech model…");
  await phone.tap("Cancel dictation");
  await settle();
  expect(phone.mac.reports).toEqual([
    expect.objectContaining({
      outcome: "cancelled",
      waitingFor: "model",
      waitedMs: expect.any(Number),
    }),
  ]);
});

it("ignores a second tap that lands on the button that took the microphone's place", async () => {
  using phone = openPhone();
  await phone.tap("Dictate");
  await phone.recorder.speak(10);
  for (const name of [DONE, SEND]) {
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
    await phone.tap(name);
  }
  expect(screen.getByRole("group", { name: "Dictation" }).dataset.phase).toBe("recording");
  await phone.recorder.speak(15);
  await phone.tap(DONE);
  await settle();
  expect(message().value).toBe("hello from the phone");
});

it("records at once on a page that has not heard from the Mac, and stops if it cannot transcribe", async () => {
  {
    using phone = openPhone({ problem: null });
    await phone.tap("Dictate");
    await phone.recorder.speak(60);
    act(() => phone.root.recordedDictationStore!.applyAvailability({}));
    await phone.tap(DONE);
    await settle();
    expect(message().value).toBe("hello from the phone");
  }
  using phone = openPhone({ problem: null });
  await phone.tap("Dictate");
  await phone.recorder.speak(60);
  act(() =>
    phone.root.recordedDictationStore!.applyAvailability({
      problem: "Your Mac has no speech model yet.",
    }),
  );
  expect(screen.getByText("Your Mac has no speech model yet.")).toBeTruthy();
  expect(phone.recorder.starts[0]!.stop).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Dictate" })).toBeTruthy();
});

it("says why it cannot transcribe or record before anything is recorded", async () => {
  {
    using phone = openPhone({ problem: "Your Mac has no speech model yet." });
    await phone.tap("Dictate");
    expect(screen.getByText("Your Mac has no speech model yet.")).toBeTruthy();
    expect(phone.recorder.start).not.toHaveBeenCalled();
    expect(phone.mac.mac.listen).not.toHaveBeenCalled();
  }
  using phone = openPhone();
  phone.recorder.refusal = new Error("Cake has no access to the microphone.");
  await phone.tap("Dictate");
  await settle();
  expect(screen.getByText("Cake has no access to the microphone.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Dictate" })).toBeTruthy();
});

it("keeps what was recorded when the microphone is taken, and continues on request", async () => {
  using phone = openPhone();
  await phone.tap("Dictate");
  await phone.recorder.speak(50);
  await phone.recorder.interrupt("A call took the microphone. Your recording is kept.");
  expect(screen.getByText(/A call took the microphone/)).toBeTruthy();
  await phone.tap("Resume");
  await phone.recorder.speak(50);
  await phone.tap(DONE);
  await settle();
  expect(phone.mac.stretches).toEqual([{ from: 0, packets: 100 }]);
  expect(message().value).toBe("hello from the phone");
  expect(phone.mac.reports[0]).toMatchObject({ interruptions: 1, recordedMs: 2_000 });
});

it("closes a microphone that opens after Done, and adds nothing from it", async () => {
  using phone = openPhone();
  await phone.tap("Dictate");
  await phone.recorder.speak(50);
  await phone.recorder.interrupt("A call took the microphone. Your recording is kept.");
  const opened = Promise.withResolvers<void>();
  phone.recorder.opening = opened.promise;
  await phone.tap("Resume");
  const transcribed = Promise.withResolvers<void>();
  phone.mac.finishing = transcribed.promise;
  await phone.tap(DONE);
  opened.resolve();
  await phone.recorder.speak(120);
  transcribed.resolve();
  await settle();
  expect(phone.recorder.starts[1]!.stop).toHaveBeenCalled();
  expect(message().value).toBe("hello from the phone");
  expect(phone.mac.stretches).toEqual([{ from: 0, packets: 50 }]);
});

it("shows the words when the chat goes away during the recording", async () => {
  using phone = openPhone();
  await phone.tap("Dictate");
  await phone.recorder.speak(50);
  phone.show(OTHER);
  act(() => phone.root.sessionRegistry.removeSession(FIRST));
  await settle();
  expect(phone.recorder.starts[0]!.stop).toHaveBeenCalled();
  expect(phone.root.toastStore.toasts.at(-1)).toMatchObject({
    title: "The chat you dictated in is gone",
    message: "hello from the phone",
  });
  expect(message().value).toBe("");
  expect(phone.prompt).not.toHaveBeenCalled();
});

it("offers to try again with the same audio when the Mac fails", async () => {
  using phone = openPhone();
  phone.mac.failFinish = refused("engine", "The speech engine stopped.");
  await phone.tap("Dictate");
  await phone.recorder.speak(70);
  await phone.tap(SEND);
  await settle();
  expect(screen.getByRole("alert").textContent).toBe(
    "The speech engine stopped. Your recording is kept.",
  );
  phone.mac.failFinish = undefined;
  await phone.tap("Try again");
  await settle();
  // The retry keeps the choice to send.
  expect(phone.prompt).toHaveBeenCalledOnce();
  expect(phone.mac.stretches).toEqual([{ from: 0, packets: 70 }]);
});

it("keeps the words that it has when it tries again", async () => {
  using phone = openPhone();
  turns(phone);
  await phone.tap("Dictate");
  await phone.recorder.speak(2 * TURN);
  await waitFor(() => expect(phone.mac.stretches).toHaveLength(2));
  phone.mac.failFinish = refused("engine", "The speech engine stopped.");
  await phone.recorder.speak(TURN);
  await phone.tap(DONE);
  await screen.findByRole("alert");
  phone.mac.failFinish = undefined;
  await phone.tap("Try again");
  await waitFor(() => expect(message().value).toBe(counted(3)));
  expect(phone.mac.stretches).toHaveLength(3);
});

it("says that a reloaded page lost its recording", async () => {
  let saved: StoreSnapshot;
  {
    using phone = openPhone();
    await phone.tap("Dictate");
    await phone.recorder.speak(30);
    saved = JSON.parse(JSON.stringify(toSnapshot(phone.root)));
    expect(JSON.stringify(saved)).not.toContain("hello");
  }
  using phone = openPhone({ snapshot: saved });
  expect(screen.getByText(/so that recording is lost/)).toBeTruthy();
  await phone.tap("Dismiss");
  expect(screen.queryByText(/so that recording is lost/)).toBeNull();
});

const REPLY = "Build widget modes first. Leave the editor as it is.";
const ADD = "Add annotation";

/** A chat with a reply to annotate. jsdom has no layout, so every selection gets the same place. */
function openReply() {
  const rect = { top: 80, right: 220, bottom: 100, left: 120, width: 100, height: 20 } as DOMRect;
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [rect],
  });
  const phone = openPhone({
    parts: [
      {
        id: "reply",
        kind: "text",
        role: "assistant",
        entryId: "7",
        text: REPLY,
        status: "complete",
      },
    ],
  });
  const chat = phone.root.sessionRegistry.findSession(FIRST)!.conversationSessionStore.chatStore;
  act(() => chat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" }));
  return Object.assign(phone, {
    chat,
    async highlight(passage: string) {
      const text = await waitFor(() => {
        const content = document.querySelector(
          '[data-part-id="reply"] [data-slot="message-content"]',
        );
        const node = content && document.createTreeWalker(content, NodeFilter.SHOW_TEXT).nextNode();
        expect(node?.textContent).toContain(passage);
        return node!;
      });
      const start = REPLY.indexOf(passage);
      window.getSelection()!.setBaseAndExtent(text, start, text, start + passage.length);
      act(() => void document.dispatchEvent(new Event("selectionchange")));
      const pill = within(await screen.findByRole("group", { name: "Text selection" }));
      await phone.user.click(pill.getByRole("button", { name: ADD }));
      return within(await screen.findByRole("dialog", { name: ADD }));
    },
    async dictate(note: Pick<ReturnType<typeof within>, "getByRole">, text: string) {
      phone.mac.text = text;
      await phone.user.click(note.getByRole("button", { name: "Dictate" }));
      await phone.recorder.speak(150);
    },
  });
}
const noteField = () => screen.queryByRole("textbox", { name: "Annotation comment" });

it("sends the words of notes that were added while they were still being dictated", async () => {
  using phone = openReply();
  for (const [passage, words] of [
    ["widget modes", "how much of an issue is that"],
    ["Leave the editor", "I do not need that as a widget"],
  ] as const) {
    const note = await phone.highlight(passage);
    await phone.dictate(note, words);
    await phone.user.click(note.getByRole("button", { name: ADD }));
    await waitFor(() => expect(noteField()).toBeNull());
  }
  expect(message().value).toBe("");
  await phone.tap("Send");
  await settle();
  expect(phone.prompt.mock.calls.map(([input]) => input)).toMatchObject([
    {
      text: "",
      attachments: [
        {
          kind: "annotation",
          annotations: [
            { selectedText: "widget modes", comment: "how much of an issue is that" },
            { selectedText: "Leave the editor", comment: "I do not need that as a widget" },
          ],
        },
      ],
    },
  ]);
  expect(phone.mac.reports.map(({ outcome }) => outcome)).toEqual(["inserted", "inserted"]);
});

it("keeps an edited note open until its words arrive, also when the Mac fails first", async () => {
  using phone = openReply();
  await phone.highlight("widget modes");
  await phone.user.type(noteField()!, "First.{Enter}");
  await phone.tap("View annotation 1");
  await phone.tap("Edit annotation");
  const details = within(screen.getByRole("dialog", { name: "Annotation details" }));
  const field = details.getByRole<HTMLTextAreaElement>("textbox");
  field.setSelectionRange(6, 6);
  phone.mac.failFinish = refused("engine", "The speech engine stopped.");
  await phone.dictate(details, "And then this.");
  await phone.tap("Save annotation");
  await settle();
  expect(details.getByRole("alert").textContent).toContain("Your recording is kept.");
  expect(phone.chat.annotations).toMatchObject([{ comment: "First." }]);

  phone.mac.failFinish = undefined;
  await phone.tap("Save annotation");
  await settle();
  expect(phone.chat.annotations).toMatchObject([{ comment: "First. And then this." }]);
});

it("asks before it leaves a note that is being dictated, and adds the words on Submit", async () => {
  using phone = openReply();
  const answer = Promise.withResolvers<void>();
  phone.mac.finishing = answer.promise;
  const note = await phone.highlight("widget modes");
  await phone.dictate(note, "do not lose this");
  await phone.user.click(message());
  const question = () =>
    within(screen.getByRole("alertdialog", { name: "Unsubmitted annotation" }));
  await phone.user.click(question().getByRole("button", { name: "Keep editing" }));
  expect(phone.recorder.starts[0]!.stop).not.toHaveBeenCalled();

  // Leaving again takes back a Submit that still waits for the words.
  await phone.user.click(note.getByRole("button", { name: ADD }));
  await phone.user.keyboard("{Escape}");
  answer.resolve();
  await settle();
  expect(phone.chat.annotations).toEqual([]);
  expect(noteField()).toHaveProperty("value", "do not lose this");
  await phone.user.click(question().getByRole("button", { name: "Submit" }));
  expect(phone.chat.annotations).toMatchObject([{ comment: "do not lose this" }]);
  expect(noteField()).toBeNull();
});

it("says that it heard nothing before it adds a note without words", async () => {
  using phone = openReply();
  const note = await phone.highlight("widget modes");
  await phone.dictate(note, " ");
  await phone.user.click(note.getByRole("button", { name: ADD }));
  await settle();
  expect(note.getByText("No speech was heard.")).toBeTruthy();
  expect(phone.chat.annotations).toEqual([]);

  await phone.user.click(note.getByRole("button", { name: ADD }));
  expect(phone.chat.annotations).toMatchObject([{ selectedText: "widget modes" }]);
});

it("sends notes with the words for the message box, and keeps words that arrive after Enter", async () => {
  using phone = openReply();
  await phone.highlight("widget modes");
  await phone.user.type(noteField()!, "This one{Enter}");
  await phone.dictate(screen, "and the rest");
  await phone.tap(SEND);
  await settle();
  const sent = () => phone.prompt.mock.calls.map(([input]) => input);
  const attachments = [{ kind: "annotation", annotations: [{ comment: "This one" }] }];
  expect(sent()).toMatchObject([{ text: "and the rest", attachments }]);

  const answer = Promise.withResolvers<void>();
  phone.mac.finishing = answer.promise;
  await phone.highlight("Leave the editor");
  await phone.user.type(noteField()!, "That one{Enter}");
  await phone.dictate(screen, "too late for this message");
  await phone.tap(DONE);
  await phone.user.type(message(), "{Enter}");
  await settle();
  answer.resolve();
  await settle();
  expect(sent()).toHaveLength(2);
  expect(message().value).toBe("too late for this message");
});

const WORDS = "Say it with these words.";

/** Opens a form, types into its field and records after that. */
async function recordInto(name: string, typed = "") {
  const form = dictatedForms[name]!();
  const phone = openPhone({ client: form.client, parts: form.parts });
  phone.mac.text = WORDS;
  const element = form.open(phone.root, FIRST);
  if (element) phone.overlay(element);
  if (form.enter) await phone.tap(form.enter);
  const field = await waitFor(() => {
    const found = [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "textarea, input[type=text]",
      ),
    ].findLast(
      (node) =>
        node !== message() && node.parentElement!.querySelector('button[aria-label="Dictate"]'),
    );
    expect(found).toBeTruthy();
    return found!;
  });
  if (typed) await phone.user.type(field, typed);
  await phone.user.click(within(field.parentElement!).getByRole("button", { name: "Dictate" }));
  await phone.recorder.speak(60);
  return {
    form,
    phone,
    field,
    // Every form ends with its own buttons, after those of the page.
    press: (label: string) =>
      phone.user.click(screen.getAllByRole("button", { name: label }).at(-1)!),
    [Symbol.dispose]: () => phone[Symbol.dispose](),
  };
}
const discardQuestion = () => screen.queryByRole("alertdialog", { name: "Discard dictation?" });

it.each(Object.keys(dictatedForms))(
  "sends typed and recorded words of a form at once: %s",
  async (name) => {
    using open = await recordInto(name, "Typed.");
    await open.press(open.form.submit);
    await settle();
    expect(open.form.sent).toHaveBeenCalledOnce();
    expect(sentBy(open.form)).toMatch(/Typed\. Say it with these words/);
  },
);

it.each(Object.keys(dictatedForms))(
  "asks before a form is closed during a recording: %s",
  async (name) => {
    using open = await recordInto(name);
    await open.press(open.form.close);
    const question = () => within(discardQuestion()!);
    await open.phone.user.click(question().getByRole("button", { name: "Keep editing" }));
    expect(open.phone.recorder.starts[0]!.stop).not.toHaveBeenCalled();
    expect(open.field.isConnected).toBe(true);

    await open.press(open.form.close);
    await open.phone.user.click(question().getByRole("button", { name: "Discard" }));
    await settle();
    expect(open.field.isConnected).toBe(false);
    expect(open.phone.mac.reports.map(({ outcome }) => outcome)).toEqual(["cancelled"]);
    expect(sentBy(open.form)).not.toContain("Say it");
    expect(open.phone.root.toastStore.toasts).toEqual([]);
  },
);

it.each([
  "scheduled message",
  "review output",
  "merge queue note",
  "branch summary focus",
  "automation prompt",
])("lets a form that needs text be submitted while the only text is recorded: %s", async (name) => {
  using open = await recordInto(name);
  await open.press(open.form.submit);
  await settle();
  expect(sentBy(open.form)).toContain("Say it with these words");
});

it("keeps a submitted form open with the reason until its words are there", async () => {
  using open = await recordInto("merge queue note", "Typed.");
  const { phone, form } = open;
  phone.mac.failFinish = refused("engine", "The speech engine stopped.");
  await open.press(form.submit);
  await settle();
  expect(screen.getByRole("alert").textContent).toContain("Your recording is kept.");
  phone.mac.failFinish = undefined;
  phone.mac.text = " ";
  await open.press(form.submit);
  await settle();
  expect(screen.getByText("No speech was heard.")).toBeTruthy();
  expect(form.sent).not.toHaveBeenCalled();
  await open.press(form.submit);
  expect(sentBy(form)).toContain("Typed.");
});

it("takes back a submit that waits for words when the form is left", async () => {
  using open = await recordInto("merge queue note");
  const answer = Promise.withResolvers<void>();
  open.phone.mac.finishing = answer.promise;
  await open.press(open.form.submit);
  await open.press(open.form.close);
  answer.resolve();
  await settle();
  await open.press("Keep editing");
  expect(open.form.sent).not.toHaveBeenCalled();
  expect(open.field.value).toBe(WORDS);
});

it("asks before a queued message is closed by a tap beside it or Escape", async () => {
  using open = await recordInto("queued message");
  await open.phone.user.click(message());
  expect(discardQuestion()).toBeTruthy();
  await open.phone.user.keyboard("{Escape}");
  expect(discardQuestion()).toBeNull();
  await open.phone.user.keyboard("{Escape}");
  expect(discardQuestion()).toBeTruthy();
  await open.press("Keep editing");
  expect(open.field.isConnected).toBe(true);
  expect(open.phone.recorder.starts[0]!.stop).not.toHaveBeenCalled();
});

it("puts the words into an interview answer before it shows the next question", async () => {
  using phone = openPhone();
  phone.mac.text = WORDS;
  phone.overlay(
    interviewForm(phone.root, FIRST, [
      { id: "notes", label: "Notes", type: "textarea" },
      { id: "more", label: "More", type: "text" },
    ]),
  );
  const form = within(screen.getByRole("form", { name: "Interview" }));
  await phone.user.click(form.getByRole("button", { name: "Dictate" }));
  await phone.recorder.speak(60);
  await phone.user.click(form.getByRole("button", { name: "Next" }));
  await settle();
  expect(form.getByRole("textbox", { name: "More" })).toBeTruthy();
  await phone.user.click(form.getByRole("button", { name: "Back" }));
  expect(form.getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" }).value).toBe(WORDS);
});

it("shows the words when a field goes away without being closed by the person", async () => {
  using open = await recordInto("extension question");
  act(() => (open.phone.root.extensionUiStore.request = undefined));
  await settle();
  expect(open.phone.root.toastStore.toasts.at(-1)).toMatchObject({
    title: "The text field you dictated in is gone",
    message: WORDS,
  });
});
