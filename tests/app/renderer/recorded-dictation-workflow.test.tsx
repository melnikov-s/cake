/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, mount, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { unframePackets } from "../../../src/contracts/dictation/opus-packets";
import {
  RecordedDictationError,
  type RecordingProgress,
} from "../../../src/contracts/dictation/recorded-dictation";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { ExtensionRequestDialog } from "../../../src/renderer/components/extension-request-dialog";
import type {
  OpusRecorder,
  OpusRecorderEvents,
} from "../../../src/renderer/dictation/opus-recorder";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import { RootStore } from "../../../src/renderer/stores/RootStore";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const FIRST = "first-session";
const OTHER = "other-session";
const lost = () => new ClientError("transport", "test", "The connection was lost.", "test");
const refused = (code: RecordedDictationError["code"], message: string) =>
  new ClientError("rejected", "test", message, "test", {
    cause: new RecordedDictationError({ code, message }),
  });
const settle = (ms = 0) =>
  act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

/** The Mac, as the real service behaves: it keeps packets in order and skips what it has. */
function fakeMac(connection: ConnectionStore) {
  const recordings = new Map<string, Uint8Array[]>();
  const state = {
    text: "hello from the phone",
    /** Holds back the answers to uploads, as a slow connection does behind a long chat. */
    answering: undefined as Promise<void> | undefined,
    /** One reply per request before the final text. */
    progress: [] as Promise<RecordingProgress>[],
    finishing: undefined as Promise<void> | undefined,
    failFinish: undefined as Error | undefined,
    reports: [] as Parameters<Client["recordedDictation"]["close"]>[0]["report"][],
  };
  type Part = Parameters<Client["recordedDictation"]["append"]>[0];
  const receive = ({ id, offset, packets }: Part) => {
    const incoming = unframePackets(Uint8Array.from(atob(packets), (c) => c.charCodeAt(0)))!;
    const kept = recordings.get(id) ?? (offset === 0 ? [] : undefined);
    if (!kept) return undefined;
    recordings.set(id, kept);
    if (offset <= kept.length) kept.push(...incoming.slice(kept.length - offset));
    return kept;
  };
  return Object.assign(state, {
    recordings,
    append: vi.fn<Client["recordedDictation"]["append"]>(async (part) => {
      if (!connection.connected) throw lost();
      const kept = receive(part);
      await state.answering;
      return { received: kept?.length ?? 0 };
    }),
    finish: vi.fn<Client["recordedDictation"]["finish"]>(async ({ total, ...part }, options) => {
      const kept = connection.connected ? receive(part) : undefined;
      const progress = state.progress.shift();
      if (progress) return { waitingFor: await progress };
      await Promise.race([
        state.finishing,
        new Promise((_, reject) =>
          options?.signal?.addEventListener("abort", () => reject(new Error("Interrupted"))),
        ),
      ]);
      if (!connection.connected) throw lost();
      if (state.failFinish) throw state.failFinish;
      if (kept?.length !== total)
        throw refused("incomplete", "Cake on your Mac no longer has the whole recording.");
      return { text: state.text };
    }),
    close: vi.fn<Client["recordedDictation"]["close"]>(async ({ id, report }) => {
      recordings.delete(id);
      state.reports.push(report);
    }),
  });
}

/** The microphone and the compression of the browser, which jsdom does not have. */
function fakeRecorder() {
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
      return { stop };
    }),
    speak: (packets: number) =>
      act(async () => {
        const { events } = starts.at(-1)!;
        for (let index = 0; index < packets; index++)
          events.packet(new Uint8Array([0x48, index % 256, 1]), performance.now());
        events.level(0.6);
      }),
    interrupt: (message: string) => act(async () => starts.at(-1)!.events.interrupted(message)),
  };
  return recorder;
}

function openPhone(options: { snapshot?: StoreSnapshot; problem?: string | null } = {}) {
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
      recordedDictation: { append: mac.append, finish: mac.finish, close: mac.close },
      sessionChats: { prompt },
      projectSessions: { open: async () => undefined },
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
    root.navigationStore.selectProjectSession(sessionId);
    root.projectWorkbenchStore.showLoadedSession(sessionId);
    return session.conversationSessionStore.chatStore;
  };
  const surface = (sessionId: string) => (
    <StoreProvider store={root}>
      <Chat store={load(sessionId)} embedded composerFocusEnabled={false} />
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
  return {
    root,
    user,
    tap,
    mac,
    recorder,
    prompt,
    connection,
    show: (sessionId: string) => view.rerender(surface(sessionId)),
    connect: (connected: boolean) => act(async () => connection.connectionChanged(connected)),
    [Symbol.dispose]() {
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
  // Two seconds are enough for a part. The rest waits for more.
  expect([...phone.mac.recordings.values()][0]).toHaveLength(250);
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
  expect(screen.getByRole("button", { name: "Dictate" })).toBeTruthy();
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
  expect(phone.mac.finish).not.toHaveBeenCalled();
  expect(phone.mac.recordings.size).toBe(0);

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
  await settle(50);
  expect(phone.root.appShellStore.activeConversation?.sessionId).toBe(FIRST);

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
  phone.mac.recordings.clear();
  await phone.connect(true);
  await settle(400);
  expect(message().value).toBe("hello from the phone");
  expect(phone.mac.finish.mock.calls.at(-1)![0].total).toBe(400);
  expect(phone.mac.reports[0]!.reconnects).toBeGreaterThan(0);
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
  await settle(400);
  expect(phone.prompt).toHaveBeenCalledOnce();
});

it("says that the model loads only when the Mac says so, and delivers the text afterwards", async () => {
  using phone = openPhone();
  const model = Promise.withResolvers<RecordingProgress>();
  const words = Promise.withResolvers<RecordingProgress>();
  const text = Promise.withResolvers<void>();
  phone.mac.progress.push(model.promise, words.promise);
  phone.mac.finishing = text.promise;
  await phone.tap("Dictate");
  await phone.recorder.speak(30);
  expect(screen.getByRole("group", { name: "Dictation" }).dataset.phase).toBe("recording");
  await phone.tap(DONE);
  // Nothing is known yet.
  expect(screen.getByText("Transcribing…")).toBeTruthy();
  await act(async () => model.resolve("model"));
  expect(screen.getByText("Loading the speech model…")).toBeTruthy();
  expect(screen.getByText(/can take a minute/)).toBeTruthy();
  await act(async () => words.resolve("words"));
  expect(screen.getByText("Transcribing…")).toBeTruthy();
  expect(screen.queryByText(/can take a minute/)).toBeNull();
  await act(async () => text.resolve());
  expect(message().value).toBe("hello from the phone");
  // Asking again carries no audio a second time.
  expect(phone.mac.finish.mock.calls.slice(1).map(([input]) => input.packets)).toEqual(
    phone.mac.finish.mock.calls.slice(1).map(() => ""),
  );
});

it("does not wait for the answers to its uploads before it asks for the text", async () => {
  using phone = openPhone();
  phone.mac.answering = new Promise(() => {});
  await phone.tap("Dictate");
  await phone.recorder.speak(280);
  await phone.tap(SEND);
  await settle();
  expect(phone.prompt.mock.calls[0]![0]).toMatchObject({ text: "hello from the phone" });
  expect(phone.mac.finish.mock.calls[0]![0].total).toBe(280);
  // The start and the question: nothing in between had to be confirmed.
  expect(phone.mac.reports[0]).toMatchObject({ outcome: "sent", requests: 2, recordedMs: 5_600 });
});

it("says when the Mac does not answer, ends the wait and tries again with the same audio", async () => {
  using phone = openPhone();
  phone.mac.answering = new Promise(() => {});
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
    expect(phone.mac.finish.mock.calls.at(-1)![0].total).toBe(60);
    expect(phone.mac.reports[0]).toMatchObject({ outcome: "inserted", failures: 1 });
  } finally {
    vi.useRealTimers();
  }
});

it("reports what a cancelled wait was for", async () => {
  using phone = openPhone();
  phone.mac.progress.push(Promise.resolve<RecordingProgress>("model"));
  phone.mac.finishing = new Promise(() => {});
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
    expect(phone.mac.append).not.toHaveBeenCalled();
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
  expect(phone.mac.finish.mock.calls[0]![0].total).toBe(100);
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
  expect(phone.mac.finish.mock.calls.map(([input]) => input.total)).toEqual([50]);
  expect(phone.mac.append.mock.calls.length).toBeLessThan(5);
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
  expect(phone.mac.finish.mock.calls.at(-1)![0].total).toBe(70);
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
