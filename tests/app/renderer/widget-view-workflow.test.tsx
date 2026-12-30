/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ArtifactRecord } from "../../../src/contracts/artifacts/artifact-contract";
import { decodeArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { AppNotifications } from "../../../src/renderer/components/app-notifications";
import { ArtifactHost } from "../../../src/renderer/components/artifact-host";
import { minutesWidget as minutes } from "../../fixtures/minutes-widget";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { runningWidgets } from "./fixtures/running-widgets";
import { spoken, spokenCapture } from "./fixtures/spoken-capture";
import { createRendererStoreFixture } from "./renderer-store-fixture";

// An HTML widget needs no bundling, and the bundler does not load beside jsdom.
vi.mock("esbuild", () => ({ build: vi.fn() }));

/** What the widget offers to its own code. */
interface WidgetApi {
  opened: string;
  dictation: Record<"start" | "pause" | "resume" | "stop" | "cancel", () => Promise<unknown>>;
  chat: { send(message: unknown): Promise<unknown> };
  actions: { set(actions: unknown): Promise<unknown> };
}

const lineageId = decodeArtifactLineageId("minutes");
const record = (id: string = lineageId): ArtifactRecord => ({
  artifact: {
    protocol: "cake.artifact/v1",
    id,
    sessionId: "author",
    revision: 3,
    title: "Minutes",
    kind: "widget",
    payload: {
      language: "html",
      source: minutes,
      brief: "Minutes",
      generationSessionId: "private",
      browser: { digest: "c".repeat(64) },
    },
    fallback: { markdown: "Minutes" },
  },
  workspacePath: "/project",
  digest: "d".repeat(64),
  createdAt: "",
  updatedAt: "",
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(options: { browserHost?: boolean; prompt?: Client["sessionChats"]["prompt"] } = {}) {
  const audio = spokenCapture([
    spoken("The budget is approved", 0),
    spoken("and the date is open", 0),
  ]);
  const widgets = runningWidgets(minutes);
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(
    options.prompt ?? (async () => TurnId.make(crypto.randomUUID())),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [
      sessionSummary({ sessionId: "planning", projectPath: "/project", title: "Planning" }),
      sessionSummary({ sessionId: "release", projectPath: "/project", title: "Release" }),
    ],
    browserHost: options.browserHost,
    microphone: audio.speech.microphone,
    client: {
      dictation: audio.speech.dictation,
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
  type Shown = Partial<React.ComponentProps<typeof ArtifactHost>>;
  const element = (shown: Shown) => (
    <StoreProvider store={root}>
      <StoreProvider store={root.fullscreenSurfaceStore}>
        <ArtifactHost
          record={record()}
          presentation="side-panel"
          stateSessionId="author"
          openedFrom="planning"
          inlineWidgets={root.inlineWidgetStore}
          {...shown}
        />
      </StoreProvider>
    </StoreProvider>
  );
  const show = async (shown: Shown = {}) => {
    const host = render(element(shown));
    const { frame, page } = await widgets.within(host.container);
    // SAFETY: the test widget publishes these for direct calls from its own code.
    const api = Reflect.get(page, "widget") as WidgetApi;
    return {
      ...host,
      frame,
      page,
      api,
      update: (next: Shown) => host.rerender(element(next)),
      ui: within(host.container),
    };
  };
  /** A real click. jsdom's own events never count as one. */
  const press = async (label: string, index = 0) => {
    const view = root.widgetViewsStore.views.filter(({ actions }) =>
      actions.some((action) => action.label === label),
    )[index]!;
    const action = view.actions.find((candidate) => candidate.label === label)!;
    await act(async () => {
      view.press(action.id, true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const notifications = () =>
    render(
      <StoreProvider store={root}>
        <AppNotifications />
      </StoreProvider>,
    );
  return {
    ...fixture,
    audio,
    widgets,
    prompt,
    show,
    press,
    notifications,
    [Symbol.dispose]() {
      cleanup();
      widgets.close();
      fixture[Symbol.dispose]();
    },
  };
}

it("offers the buttons of each view and state on Cake's toolbar", async () => {
  using test = setup();
  const chat = await test.show({ presentation: "inline" });
  await waitFor(() => expect(chat.ui.getByRole("button", { name: "Copy minutes" })).toBeTruthy());
  const panel = await test.show();
  await waitFor(() => expect(panel.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  expect(chat.ui.queryByRole("button", { name: "Take minutes" })).toBeNull();
  expect(panel.page.document.querySelector("#shown")!.textContent).toBe("artifacts Planning");

  await userEvent.click(panel.ui.getByRole("button", { name: "View Minutes fullscreen" }));
  await waitFor(() =>
    expect(panel.page.document.querySelector("#shown")!.textContent).toBe("fullscreen Planning"),
  );
  const fullscreen = within(screen.getByRole("dialog"));
  expect(fullscreen.getByRole("button", { name: "Take minutes" })).toBeTruthy();

  await test.press("Take minutes");
  await test.audio.wait(300);
  expect(fullscreen.queryByRole("button", { name: "Take minutes" })).toBeNull();
  expect(
    fullscreen.getByRole("button", { name: "Mark this moment" }).getAttribute("aria-pressed"),
  ).toBe("false");
  await test.press("Mark this moment");
  expect(
    fullscreen.getByRole("button", { name: "Mark this moment" }).getAttribute("aria-pressed"),
  ).toBe("true");
  // The other view still has its own.
  expect(chat.ui.getByRole("button", { name: "Copy minutes" })).toBeTruthy();
});

it("sends speech, times and a picture to the chat of the view, once, and leaves its draft alone", async () => {
  using test = setup({
    prompt: vi
      .fn<Client["sessionChats"]["prompt"]>(async () => TurnId.make(crypto.randomUUID()))
      .mockRejectedValueOnce(new Error("Connection lost")),
  });
  const draft = test.root.sessionRegistry.load("planning", "/project").conversationSessionStore
    .composerStore.draftStore;
  draft.setText("Keep my unsent draft");
  const view = await test.show();
  test.notifications();
  await test.press("Take minutes");
  await test.audio.wait(800);
  await test.press("Mark this moment");
  await test.press("Pause");
  expect(test.audio.listening).toBe(false);
  // Time that passes in the break belongs to no word and no stamp.
  await test.audio.wait(5_000);
  await test.press("Mark this moment");
  await test.press("Resume");
  await test.audio.wait(1_000);

  await test.press("Send minutes");
  await screen.findByText(/did not work in Minutes/);
  expect(screen.getByText("Connection lost")).toBeTruthy();
  await test.press("Send minutes");
  await screen.findByText("Sent to “Planning”");
  expect(test.prompt).toHaveBeenCalledTimes(2);
  const [first, second] = test.prompt.mock.calls.map(([message]) => message);
  // The first one may have arrived although its answer did not. The backend knows it by its ID.
  expect(second).toEqual(first);
  expect(first).toMatchObject({
    sessionId: "planning",
    text: "From the widget “Minutes” (cake://artifact/minutes@r3):\n\nThe budget is approved | 800:is, 800:is",
    attachments: [{ mimeType: "image/png" }],
  });
  expect(draft.text).toBe("Keep my unsent draft");
  await waitFor(() => expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());

  await expect(view.api.chat.send({ id: "two", text: "Once" })).rejects.toThrow(
    "only after the user clicks",
  );
  await test.press("Take minutes");
  await act(async () => {
    await view.api.chat.send({ id: `${view.api.opened}-0`, text: "again" });
    await Promise.all([
      view.api.chat.send({ id: "two", text: "Once" }),
      view.api.chat.send({ id: "two", text: "Once" }),
    ]);
  });
  expect(test.prompt).toHaveBeenCalledTimes(3);
  // One click is one message.
  await expect(view.api.chat.send({ id: "three", text: "More" })).rejects.toThrow(
    "only after the user clicks",
  );
});

it("starts the microphone only after a real click on the toolbar of the same view", async () => {
  using test = setup();
  const view = await test.show();
  const other = await test.show({ record: record("agenda") });
  const button = await waitFor(() => view.ui.getByRole("button", { name: "Take minutes" }));
  await expect(view.api.dictation.start()).rejects.toThrow("only right after the user clicks");
  await userEvent.click(button);
  await act(async () => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(test.audio.listening).toBe(false);

  await test.press("Take minutes");
  await test.audio.wait(200);
  expect(test.audio.listening).toBe(true);
  // One click is one start, for one view.
  await expect(other.api.dictation.start()).rejects.toThrow("only right after the user clicks");
  await act(async () => view.api.dictation.pause());
  await expect(view.api.dictation.resume()).rejects.toThrow("only right after the user clicks");
  await test.press("Mark this moment");
  await test.audio.wait(4_000);
  await expect(view.api.dictation.resume()).rejects.toThrow("only right after the user clicks");
  expect(test.audio.listening).toBe(false);
});

it("says why recording is impossible in the browser app", async () => {
  using test = setup({ browserHost: true });
  const view = await test.show();
  await waitFor(() => expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  test.notifications();
  await test.press("Take minutes");
  await screen.findByText("Recording in a widget needs the Cake desktop app.");
  expect(test.audio.listening).toBe(false);
});

it("lets only one thing record: another widget, dictation or voice mode takes over", async () => {
  using test = setup();
  const first = await test.show();
  const second = await test.show({ record: record("agenda") });
  await waitFor(() => expect(second.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  const [one, two] = test.root.widgetViewsStore.views;
  await test.press("Take minutes");
  await test.audio.wait(300);
  await test.press("Take minutes");
  await test.audio.wait(300);
  expect(one!.recording?.active).toBe(false);
  expect(two!.recording?.active).toBe(true);
  expect(first.ui.getByRole("button", { name: "Discard the recording in Minutes" })).toBeTruthy();

  await act(async () => test.root.dictationStore.props.beforeCapture!());
  expect(two!.recording?.active).toBe(false);
  await test.press("Resume", 1);
  await test.audio.wait(300);
  expect(two!.recording?.active).toBe(true);
  act(() => test.root.conversationModeStore.props.claimCapture!());
  expect(two!.recording?.active).toBe(false);
  expect(two!.recording?.error).toContain("Voice mode started listening");
  // A screenshot records in a window of its own, which this one notices by its claim.
  await test.press("Resume", 1);
  await test.audio.wait(300);
  act(() => test.root.dictationStore.props.onCaptureTaken!());
  expect(two!.recording?.active).toBe(false);
});

it("stops with Cake's own button, with a reload and with the loss of its chat, and keeps the words", async () => {
  using test = setup();
  const view = await test.show();
  await waitFor(() => expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  await test.press("Take minutes");
  await test.audio.wait(1_000);
  await act(async () => view.api.actions.set([]));
  await userEvent.click(view.ui.getByRole("button", { name: "Stop recording in Minutes" }));
  expect(test.audio.listening).toBe(false);
  await waitFor(() =>
    expect(view.page.document.querySelector("#lines")!.textContent).toContain("The budget"),
  );

  await test.press("Resume");
  await test.audio.wait(300);
  const reloaded = await test.widgets.load(view.frame);
  expect(test.audio.listening).toBe(false);
  await waitFor(() =>
    expect(reloaded.document.querySelector("#lines")!.textContent).toContain("The budget"),
  );

  await test.press("Resume");
  await test.audio.wait(300);
  expect(test.audio.listening).toBe(true);
  view.update({ openedFrom: "release" });
  await waitFor(() => expect(test.audio.listening).toBe(false));
  expect(view.ui.getByRole("button", { name: "Discard the recording in Minutes" })).toBeTruthy();
  // A document that Cake did not write says nothing about itself.
  await test.press("Resume");
  await test.audio.wait(300);
  act(() => void view.frame.dispatchEvent(new Event("load")));
  expect(test.audio.listening).toBe(false);
});

it("hands over the words of a view that closes, and holds the window while a recording is open", async () => {
  using test = setup();
  const view = await test.show();
  test.notifications();
  await waitFor(() => expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  const leaves = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(leaves()).toBe(true);
  await test.press("Take minutes");
  await test.audio.wait(1_000);
  let left = true;
  act(() => {
    left = leaves();
  });
  expect(left).toBe(false);
  expect(test.audio.listening).toBe(false);
  expect(screen.getByText("Minutes still has a recording")).toBeTruthy();
  view.unmount();
  await screen.findByText("Recording in Minutes ended because the widget was closed");
  const user = userEvent.setup();
  const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await user.click(screen.getByRole("button", { name: "Copy words" }));
  expect(written).toHaveBeenCalledWith("The budget");
  expect(test.root.widgetViewsStore.views).toHaveLength(0);
  expect(leaves()).toBe(true);
});

it("keeps the revision with the unsent recording until it is over", async () => {
  using test = setup();
  const view = await test.show();
  await waitFor(() => expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  await test.press("Take minutes");
  await test.audio.wait(300);
  const { artifact } = record();
  const next = { ...record(), artifact: { ...artifact, revision: 4 } } as ArtifactRecord;
  view.update({ record: next });
  expect(view.container.querySelector("iframe")).toBe(view.frame);
  expect(test.audio.listening).toBe(true);
  act(() => test.root.widgetViewsStore.views[0]!.discard());
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBe(view.frame));
});

it("rejects what a widget may not put on the toolbar or into a chat", async () => {
  using test = setup();
  const view = await test.show({ openedFrom: null });
  await waitFor(() => expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy());
  const { actions, chat } = view.api;
  const action = { id: "a", label: "A" };
  for (const invalid of [
    Array.from({ length: 13 }, (_, index) => ({ ...action, id: `a${index}` })),
    [action, action],
    [{ ...action, label: "x".repeat(41) }],
    [{ ...action, label: "Two\nlines" }],
    [{ ...action, label: "\u202Egnidrocer potS" }],
    [{ ...action, icon: "stop" }],
    [{ ...action, icon: "<svg>" }],
    [{ ...action, disabled: "y".repeat(201) }],
  ])
    await expect(actions.set(invalid)).rejects.toThrow("Invalid actions");
  expect(view.ui.getByRole("button", { name: "Take minutes" })).toBeTruthy();

  await expect(chat.send({ text: "Hello" })).rejects.toThrow("belongs to no chat");
  view.update({ openedFrom: "planning" });
  await test.press("Take minutes");
  for (const [invalid, reason] of [
    [{ text: " " }, "Invalid message"],
    [{ text: "x".repeat(100_001) }, "Invalid message"],
    [{ text: "x", images: ["https://example.com/a.png"] }, "Invalid message"],
    [{ text: "x", images: Array.from({ length: 21 }, () => new Blob(["x"])) }, "Invalid message"],
    [{ text: "x", images: [new Blob(["<svg onload=alert(1)>"], { type: "image/png" })] }, "PNG"],
  ] as const)
    await act(async () => expect(chat.send(invalid)).rejects.toThrow(reason));
  expect(test.prompt).not.toHaveBeenCalled();
});
