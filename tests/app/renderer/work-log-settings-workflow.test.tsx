/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";
import { configurationSnapshot } from "./chat-configuration-workflow-fixture";
import { createCommandClientFinishFixture } from "./command-client-finish-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestCakeAppearance } from "./test-client";
import { addedFile, readFile } from "./work-log-presentation-workflow-fixture";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSettings(
  options: { snapshot?: StoreSnapshot; cakeAppearance?: TestCakeAppearance } = {},
) {
  const fixture = createRendererStoreFixture(options);
  const settings = fixture.root.settingsStore;
  settings.applyApplicationState(0, defaultApplicationState());
  const view = render(
    <StoreProvider store={fixture.root}>
      <SettingsPage settings={settings} />
    </StoreProvider>,
  );
  return {
    root: fixture.root,
    user: userEvent.setup(),
    saved: fixture.cakeAppearance,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const choices = () => ({
  view: screen.getByRole<HTMLSelectElement>("combobox", { name: "Work log view" }).value,
  detail: screen.getByRole<HTMLSelectElement>("combobox", { name: "Work log detail" }).value,
});

it("finds the work log options by their old menu name and saves one choice for all chats", async () => {
  let saved: TestCakeAppearance;
  {
    using fixture = renderSettings();
    const search = screen.getByRole("searchbox", { name: "Search settings" });
    await fixture.user.type(search, "conversation options");
    const pages = within(screen.getByRole("navigation", { name: "Settings pages" }));
    await fixture.user.click(pages.getByRole("button", { name: "Work log view" }));
    expect(choices()).toEqual({ view: "auto", detail: "collapsed" });
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Work log view" }),
      "Diff",
    );
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Work log detail" }),
      "Compact",
    );
    expect(choices()).toEqual({ view: "diff", detail: "expanded" });
    saved = fixture.saved;
  }
  using restored = renderSettings({ cakeAppearance: saved });
  act(() => {
    restored.root.settingsStore.activePage = "appearance";
  });
  expect(choices()).toEqual({ view: "diff", detail: "expanded" });
});

it("carries over a choice that the conversation options menu saved", () => {
  // The window state as versions with that menu wrote it.
  using fixture = renderSettings({
    snapshot: {
      state: {},
      children: {
        settingsStore: {
          state: {},
          children: {
            appearance: {
              state: { workLogViewMode: "log", workLogsExpansion: "fully-expanded" },
              children: {},
            },
          },
        },
      },
    },
  });
  act(() => {
    fixture.root.settingsStore.activePage = "appearance";
  });
  expect(choices()).toEqual({ view: "log", detail: "fully-expanded" });
});

it("lets agents read and change the options that Settings shows", async () => {
  using fixture = createCommandClientFinishFixture();
  fixture.root.settingsStore.applyApplicationState(0, defaultApplicationState());
  fixture.root.settingsStore.activePage = "appearance";
  const view = render(
    <StoreProvider store={fixture.root}>
      <SettingsPage settings={fixture.root.settingsStore} />
    </StoreProvider>,
  );
  await userEvent
    .setup()
    .selectOptions(screen.getByRole("combobox", { name: "Work log view" }), "Diff");
  expect(await fixture.invoke("settings.window.get", { section: "appearance" })).toMatchObject({
    ok: true,
    settings: { workLogViewMode: "diff", workLogsExpansion: "collapsed" },
  });
  const changes = { workLogViewMode: "log", workLogsExpansion: "expanded" };
  await act(async () => {
    expect(
      await fixture.invoke("settings.window.update", { section: "appearance", changes }),
    ).toMatchObject({ ok: true, settings: changes });
  });
  expect(choices()).toEqual({ view: "log", detail: "expanded" });
  view.unmount();
});

/** The app with one chat, whose work log has a read and an edit. */
async function renderChatWithEdits() {
  const fixture = renderAppShellNavigation({}, { names: ["alpha"], history: ["alpha"] });
  const { root, user } = fixture;
  const parts: UiPart[] = [readFile("first"), addedFile()];
  root.sessionRegistry
    .findSession("alpha")!
    .conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
  act(() => {
    applyConversationUpdate(fixture.models.projectConversation("alpha", "/alpha"), {
      _tag: "Snapshot",
      revision: 2,
      snapshot: { ...configurationSnapshot("alpha", []), parts },
    });
  });
  const title = () => screen.findByText("Work log", { exact: true });
  await title();
  const leaveSettings = async () => {
    await user.click(screen.getByRole("button", { name: "Back to chat" }));
    return within((await title()).closest("details")!);
  };
  const openSettings = async () => {
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByText("Work log", { exact: true })).toBeNull());
  };
  return {
    user,
    log: async () => within((await title()).closest("details")!),
    // The message list takes no clicks until its first layout is done.
    toggleLog: () => waitFor(async () => user.click(await title())),
    async visitSettings() {
      await openSettings();
      return leaveSettings();
    },
    async chooseDetail(detail: "Collapsed" | "Compact" | "Full") {
      await openSettings();
      await user.click(await screen.findByRole("button", { name: "Appearance" }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Work log detail" }), detail);
      return leaveSettings();
    },
    [Symbol.dispose]: () => fixture[Symbol.dispose](),
  };
}

type Log = ReturnType<typeof within>;
/** Whether a step in the log is open. The list draws its steps shortly after it appears. */
const stepOpen = async (log: Log, name: string) =>
  (await log.findByRole("button", { name })).getAttribute("aria-expanded") === "true";
const showSteps = (log: Log) => log.getByRole("button", { name: /View steps$/ });
const hideSteps = (log: Log) => log.getByRole("button", { name: /Hide steps$/ });
const expectDiff = (log: Log) =>
  expect(log.getByRole("region", { name: "File changes to src/added.ts" })).toBeDefined();

it("shows every step of a log with edits on Full, and only the diff on Compact", async () => {
  using chat = await renderChatWithEdits();
  let log = await chat.chooseDetail("Compact");
  expectDiff(log);
  // Closing the steps before Full is chosen says nothing about Full.
  await chat.user.click(showSteps(log));
  await chat.user.click(hideSteps(log));
  expect(showSteps(log)).toBeDefined();

  log = await chat.chooseDetail("Full");
  expectDiff(log);
  expect(await stepOpen(log, "read")).toBe(true);
  expect(await stepOpen(log, "write")).toBe(true);
  expect(log.getByText("Contents of first")).toBeDefined();

  // Steps that the user closes on Full stay closed.
  await chat.user.click(hideSteps(log));
  log = await chat.visitSettings();
  expectDiff(log);
  expect(showSteps(log)).toBeDefined();
});

it("keeps the steps the user opened in a log with edits through a visit to Settings", async () => {
  using chat = await renderChatWithEdits();
  await chat.toggleLog();
  let log = await chat.log();
  await chat.user.click(showSteps(log));
  await chat.user.click(await log.findByRole("button", { name: "read" }));
  expect(await stepOpen(log, "read")).toBe(true);

  log = await chat.visitSettings();
  expect(await stepOpen(log, "read")).toBe(true);
  expect(await stepOpen(log, "write")).toBe(false);
  expect(log.getByText("Contents of first")).toBeDefined();
});
