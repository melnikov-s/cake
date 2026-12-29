/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { createCommandClientFinishFixture } from "./command-client-finish-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

function renderSettings(snapshot?: StoreSnapshot) {
  const fixture = createRendererStoreFixture({ snapshot });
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
    savedSnapshot: () => toSnapshot(fixture.root) ?? {},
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
  let saved: StoreSnapshot;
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
    saved = fixture.savedSnapshot();
  }
  using restored = renderSettings(saved);
  act(() => {
    restored.root.settingsStore.activePage = "appearance";
  });
  expect(choices()).toEqual({ view: "diff", detail: "expanded" });
});

it("carries over a choice that the conversation options menu saved", () => {
  // The window state as versions with that menu wrote it.
  using fixture = renderSettings({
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
