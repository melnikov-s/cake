/** @vitest-environment jsdom */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { createStore, mount, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { observer, StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyAppearance } from "../../../src/contracts/application/appearance";
import {
  changeCakeAppearance,
  getAppearance,
  observeAppearance,
} from "../../../src/domain/application/appearance";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import { startAppearance } from "../../../src/renderer/bootstrap/start-appearance";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { useAppDocument } from "../../../src/renderer/hooks/use-app-document";
import {
  keepDeviceAppearance,
  savedDeviceAppearance,
} from "../../../src/renderer/persistence/device-appearance";
import { DesktopConnectionStore } from "../../../src/renderer/stores/DesktopConnectionStore";
import type { RootStore } from "../../../src/renderer/stores/RootStore";
import { makeAppearanceStorageLive } from "../../../src/services/storage/AppearanceStorage";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { testCakeAppearance } from "./test-client";

const userAgent = (value: string, maxTouchPoints = 5) => {
  vi.stubGlobal(
    "navigator",
    Object.create(navigator, {
      userAgent: { value },
      maxTouchPoints: { value: maxTouchPoints },
    }),
  );
};
const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) Mobile/15E148 Safari/604.1";
const macSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/27.0 Safari/605.1.15";

const ocean = JSON.stringify({
  name: "Ocean",
  type: "dark",
  colors: { "editor.background": "#102030", "editor.foreground": "#eeeeee" },
});
const themeFile = (content: string) => {
  const file = new File([content], "theme.json", { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => content });
  return file;
};

const closing: (() => unknown)[] = [];
beforeEach(() => {
  localStorage.clear();
  userAgent(iPhone);
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  cleanup();
  vi.unstubAllGlobals();
});

/** Cake's backend with its real appearance storage, for a Mac window and any number of devices. */
function startBackend() {
  const directory = mkdtempSync(join(tmpdir(), "cake-device-appearance-"));
  closing.push(() => rmSync(directory, { recursive: true, force: true }));
  const runtime = ManagedRuntime.make(
    makeAppearanceStorageLive(directory).pipe(Layer.provide(BootstrapLive)),
  );
  closing.push(() => runtime.dispose());
  const connect = (root: RootStore) => {
    const stop = new AbortController();
    void runtime
      .runPromise(
        Stream.unwrap(observeAppearance()).pipe(
          Stream.runForEach((value) =>
            Effect.sync(() => act(() => root.settingsStore.appearance.applyCakeAppearance(value))),
          ),
        ),
        { signal: stop.signal },
      )
      .catch(() => undefined);
    return () => stop.abort();
  };
  return {
    appearance: () => runtime.runPromise(getAppearance()).then(({ appearance }) => appearance),
    application: {
      getAppearance: () => runtime.runPromise(getAppearance()),
      changeAppearance: (change: Parameters<typeof changeCakeAppearance>[0]) =>
        runtime.runPromise(changeCakeAppearance(change)),
    },
    connect,
  };
}
type Backend = ReturnType<typeof startBackend>;

const Page = observer(function Page({ root, browser }: { root: RootStore; browser: boolean }) {
  return <SettingsPage settings={root.settingsStore} browserMode={browser} />;
});
const Document = observer(function Document({ root }: { root: RootStore }) {
  useAppDocument(root);
  return null;
});

function show(root: RootStore, browser: boolean, disposeFixture: () => void) {
  act(() => root.settingsStore.selectPage("appearance"));
  const view = render(
    <StoreProvider store={root}>
      {browser && <Document root={root} />}
      <Page root={root} browser={browser} />
    </StoreProvider>,
  );
  const page = within(view.container);
  const user = userEvent.setup();
  return {
    root,
    page,
    user,
    appearance: root.settingsStore.appearance,
    choose: (name: string) => user.click(page.getByRole("button", { name })),
    follow: (label: string) =>
      user.click(page.getByRole("button", { name: `Use Cake's setting for ${label}` })),
    /** The settings that offer to follow Cake again. */
    changedHere: () =>
      page
        .queryAllByRole("button", { name: /^Use Cake's setting for / })
        .map((button) => button.getAttribute("aria-label")!.replace("Use Cake's setting for ", "")),
    mode: () =>
      ["Light", "Dark", "System"].find(
        (name) => page.getByRole("button", { name }).getAttribute("aria-pressed") === "true",
      ),
    switchedOn: (name: string) =>
      page.getByRole("switch", { name }).getAttribute("aria-checked") === "true",
    background: () => document.documentElement.style.getPropertyValue("--background"),
    agent: async (command: string, input: object) => {
      let result: unknown;
      await act(async () => {
        result = await root.applicationControlStore.invoke({
          name: command,
          arguments: JSON.parse(JSON.stringify(input)),
        });
      });
      return result;
    },
    close() {
      view.unmount();
      disposeFixture();
    },
  };
}

/** The Mac app. */
async function openMac(backend: Backend) {
  const fixture = createRendererStoreFixture({ client: { application: backend.application } });
  startAppearance(fixture.root, undefined, await backend.application.getAppearance());
  const disconnect = backend.connect(fixture.root);
  const mac = show(fixture.root, false, () => {
    disconnect();
    fixture[Symbol.dispose]();
  });
  closing.push(mac.close);
  return mac;
}

/** One page load on the phone. It has what the browser kept, and Cake's appearance once connected. */
function openPhone(backend?: Backend, snapshot?: StoreSnapshot) {
  const fixture = createRendererStoreFixture({
    browserHost: true,
    client: { application: {} },
    cakeAppearance: testCakeAppearance(),
  });
  const { appearance } = fixture.root.settingsStore;
  // As browser-main.ts does it.
  const saved = savedDeviceAppearance(localStorage);
  startAppearance(fixture.root, snapshot, undefined);
  if (saved.own) appearance.applyOwnAppearance(saved.own);
  if (saved.followed) appearance.applyCakeAppearance({ revision: 0, appearance: saved.followed });
  const stopKeeping = keepDeviceAppearance(appearance, localStorage, (error) => {
    throw error;
  });
  const disconnect = backend?.connect(fixture.root);
  let open = true;
  const phone = show(fixture.root, true, () => {
    if (!open) return;
    open = false;
    disconnect?.();
    stopKeeping();
    fixture[Symbol.dispose]();
  });
  closing.push(phone.close);
  return phone;
}

it("follows the Mac on a phone, also after a later change on the Mac", async () => {
  const backend = startBackend();
  const mac = await openMac(backend);
  await mac.choose("Dark");
  await mac.user.upload(mac.page.getByLabelText("Import VS Code theme"), themeFile(ocean));
  await mac.page.findByRole("button", { name: "Ocean theme" });

  const phone = openPhone(backend);
  await waitFor(() => expect(phone.mode()).toBe("Dark"));
  // The theme that was imported on the Mac.
  await waitFor(() => expect(phone.background()).toBe("#102030"));
  expect(phone.changedHere()).toEqual([]);

  await mac.user.click(mac.page.getByRole("switch", { name: "Project avatars" }));
  await mac.choose("Light");
  await waitFor(() => expect(phone.mode()).toBe("Light"));
  expect(phone.switchedOn("Project avatars")).toBe(false);
  act(() => mac.appearance.setTodoListLayout("project"));
  await waitFor(() =>
    expect(phone.page.getByRole("combobox", { name: "To-do list layout" })).toHaveProperty(
      "value",
      "project",
    ),
  );
  expect(phone.changedHere()).toEqual([]);
});

it("keeps a change on the phone apart from the Mac, also after a new page load", async () => {
  const backend = startBackend();
  const mac = await openMac(backend);
  await mac.user.upload(mac.page.getByLabelText("Import VS Code theme"), themeFile(ocean));
  await waitFor(async () => expect((await backend.appearance()).importedThemes).toHaveLength(1));
  await mac.choose("Light");
  await waitFor(async () => expect((await backend.appearance()).values.theme).toBe("light"));
  const before = await backend.appearance();

  let phone = openPhone(backend);
  await waitFor(() => expect(phone.mode()).toBe("Light"));
  await phone.choose("Dark");
  await phone.user.selectOptions(
    phone.page.getByRole("combobox", { name: "To-do list layout" }),
    "project",
  );
  expect(phone.changedHere()).toEqual(["mode", "To-do list layout"]);
  expect(phone.background()).toBe("#102030");
  expect(await backend.appearance()).toEqual(before);
  expect(mac.mode()).toBe("Light");
  expect(mac.appearance.todoListLayout).toBe("flat");
  phone.close();

  // The new page knows all of it before it is connected.
  phone = openPhone();
  expect(phone.mode()).toBe("Dark");
  expect(phone.background()).toBe("#102030");
  expect(phone.changedHere()).toEqual(["mode", "To-do list layout"]);
  phone.close();

  // The rest still follows, and the phone's own choice stays when the Mac changes it.
  phone = openPhone(backend);
  await mac.user.click(mac.page.getByRole("switch", { name: "Session avatars" }));
  await mac.choose("System");
  await waitFor(() => expect(phone.switchedOn("Session avatars")).toBe(false));
  expect(phone.mode()).toBe("Dark");
});

it("goes back with Use Cake's setting, one setting at a time", async () => {
  const backend = startBackend();
  const mac = await openMac(backend);
  await mac.choose("Dark");
  await waitFor(async () => expect((await backend.appearance()).values.theme).toBe("dark"));
  const phone = openPhone(backend);
  await waitFor(() => expect(phone.mode()).toBe("Dark"));

  // The same as the Mac has now, and still the phone's own.
  await phone.choose("Dark");
  await phone.user.click(phone.page.getByRole("switch", { name: "Blinders Mode" }));
  expect(phone.changedHere()).toEqual(["mode", "Blinders Mode"]);
  await mac.choose("Light");
  await waitFor(() => expect(mac.mode()).toBe("Light"));
  expect(phone.mode()).toBe("Dark");

  await phone.follow("mode");
  expect(phone.mode()).toBe("Light");
  expect(phone.changedHere()).toEqual(["Blinders Mode"]);
  await phone.follow("Blinders Mode");
  expect(phone.switchedOn("Blinders Mode")).toBe(false);
  phone.close();
  expect(openPhone(backend).changedHere()).toEqual([]);
});

it("keeps the schedule in one piece, and lets the phone's own mode end one that it only follows", async () => {
  const backend = startBackend();
  const mac = await openMac(backend);
  act(() => mac.appearance.setDarkTime("start", "00:00"));
  act(() => mac.appearance.setDarkTime("end", "23:59"));
  await mac.user.click(mac.page.getByRole("switch", { name: "Dynamic Theme" }));
  const phone = openPhone(backend);
  await waitFor(() => expect(phone.appearance.darkEnd).toBe("23:59"));
  await waitFor(() => expect(phone.switchedOn("Dynamic Theme")).toBe(true));

  await phone.choose("Light");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(phone.changedHere()).toEqual(["mode"]);
  await phone.follow("mode");
  expect(phone.switchedOn("Dynamic Theme")).toBe(true);

  act(() => phone.appearance.setDarkTime("start", "22:00"));
  expect(phone.changedHere()).toEqual(["Dynamic Theme"]);
  act(() => mac.appearance.setDarkTime("end", "05:00"));
  await waitFor(() => expect(mac.appearance.darkEnd).toBe("05:00"));
  // The Mac shows its pending edit immediately; wait for the saved schedule to reach the phone.
  await waitFor(() => expect(phone.appearance.followed.values.darkEnd).toBe("05:00"));
  expect(phone.appearance).toMatchObject({ darkStart: "22:00", darkEnd: "23:59" });
  await phone.follow("Dynamic Theme");
  expect(phone.appearance).toMatchObject({ darkStart: "00:00", darkEnd: "05:00" });
});

it("keeps a theme imported on the phone there, and falls back when the Mac removes one", async () => {
  const backend = startBackend();
  const mac = await openMac(backend);
  await mac.choose("Dark");
  await mac.user.upload(mac.page.getByLabelText("Import VS Code theme"), themeFile(ocean));
  await mac.page.findByRole("button", { name: "Ocean theme" });
  const phone = openPhone(backend);
  await phone.page.findByRole("button", { name: "Ocean theme" });

  await phone.choose("Ocean theme");
  expect(phone.changedHere()).toEqual(["Dark theme"]);
  // It is the Mac's theme to remove.
  expect(phone.page.queryByRole("button", { name: "Remove dark theme" })).toBeNull();
  await phone.user.upload(
    phone.page.getByLabelText("Import VS Code theme"),
    themeFile(ocean.replace("Ocean", "Reef").replace("#102030", "#203040")),
  );
  await phone.page.findByRole("button", { name: "Reef theme" });
  expect(phone.background()).toBe("#203040");
  expect((await backend.appearance()).importedThemes.map(({ name }) => name)).toEqual(["Ocean"]);
  await phone.choose("Remove dark theme");
  expect(phone.background()).toBe("#102030");
  expect(phone.changedHere()).toEqual([]);

  await phone.choose("Ocean theme");
  await mac.choose("Remove dark theme");
  await waitFor(() => expect(phone.page.queryByRole("button", { name: "Ocean theme" })).toBeNull());
  expect(phone.background()).toBe("");
  expect(phone.changedHere()).toEqual([]);
});

it("follows Cake again once the browser cleared its storage, and shows another tab's change", async () => {
  const backend = startBackend();
  const phone = openPhone(backend);
  await phone.choose("Dark");
  const own = localStorage.getItem("cake.browser.appearance.v1")!;
  const changed = (key: string | null) =>
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
    });

  localStorage.setItem("cake.browser.appearance.v1", own.replace("dark", "light"));
  changed("cake.browser.appearance.v1");
  expect(phone.mode()).toBe("Light");
  localStorage.clear();
  changed(null);
  expect(phone.mode()).toBe("System");
  expect(phone.changedHere()).toEqual([]);
});

it.each([
  [iPhone, 5, "This iPhone"],
  [macSafari, 5, "This iPad"],
  [macSafari, 0, "This browser"],
])("groups the settings by what they belong to in a browser (%s, %i)", (agent, touch, device) => {
  userAgent(agent, touch);
  const phone = openPhone();
  const menu = phone.page.getByRole("combobox", { name: "Settings section" });
  const groups = [...menu.querySelectorAll("optgroup")].map((group) => [
    group.label,
    [...group.children].map((option) => option.textContent),
  ]);
  expect(groups.map(([label]) => label)).toEqual([device, "Cake"]);
  expect(groups[0]![1]).toEqual(["Appearance"]);
  expect(groups[1]![1]).toContain("Models");
  expect(groups[1]![1]).toContain("Hotkeys");
  expect(groups[1]![1]).not.toContain("Appearance");
  const sidebar = phone.page.getByRole("navigation", { name: "Settings pages" });
  expect([...sidebar.querySelectorAll("p")].map(({ textContent }) => textContent)).toEqual([
    device,
    "Cake",
  ]);
});

it("changes the device an agent acts on, and says which one that was", async () => {
  const backend = startBackend();
  const mac = await openMac(backend);
  const phone = openPhone(backend);
  const update = (changes: object) => ({ section: "appearance", changes });

  expect(await mac.agent("settings.window.update", update({ theme: "dark" }))).toMatchObject({
    ok: true,
    scope: "cake",
    settings: { theme: "dark" },
  });
  // Acknowledged once it is saved.
  expect((await backend.appearance()).values.theme).toBe("dark");
  await waitFor(() => expect(phone.mode()).toBe("Dark"));
  expect(await phone.agent("settings.window.get", { section: "appearance" })).toMatchObject({
    scope: "device",
    device: "This iPhone",
    own: [],
    settings: { theme: "dark" },
  });

  expect(
    await phone.agent("settings.window.update", update({ theme: "light", blindersEnabled: true })),
  ).toMatchObject({
    scope: "device",
    own: ["theme", "blindersEnabled"],
    settings: { theme: "light", blindersEnabled: true },
  });
  expect(
    await phone.agent("themes.apply", { choice: "bundled:nord", application: "now" }),
  ).toMatchObject({
    ok: true,
    visible: true,
    previous: { own: ["theme", "blindersEnabled"] },
    state: {
      scope: "device",
      device: "This iPhone",
      appearance: "dark",
      darkTheme: "bundled:nord",
    },
  });
  expect((await backend.appearance()).values).toEqual({ theme: "dark" });
  expect(mac.mode()).toBe("Dark");

  expect(
    await phone.agent("settings.window.update", update({ theme: null, darkTheme: null })),
  ).toMatchObject({ own: ["blindersEnabled"], settings: { darkTheme: "bundled:cake-dark" } });
  const refused = await mac.agent("settings.window.update", update({ theme: null })).catch(String);
  expect(JSON.stringify(refused)).toContain("nothing to follow");
});

it("keeps what the phone showed before the update, if the tab is still open", () => {
  const phone = openPhone(undefined, {
    state: {},
    children: {
      settingsStore: {
        state: {},
        children: {
          appearance: { state: { theme: "dark", projectAvatarsEnabled: true }, children: {} },
        },
      },
    },
  });
  expect(phone.mode()).toBe("Dark");
  expect(phone.changedHere()).toEqual(["mode"]);
});

it("keeps a desktop of another computer's Cake as a device of its own", async () => {
  const connection = mount(
    createStore(DesktopConnectionStore, {
      host: { kind: "remote", url: "http://cake.test" },
      client: () => {
        throw new Error("Unused");
      },
      connect: async () => undefined,
    }),
  );
  closing.push(() => connection[Symbol.dispose]());
  const cakeAppearance = testCakeAppearance({ values: { theme: "dark" }, importedThemes: [] });
  const open = (snapshot: StoreSnapshot) => {
    const fixture = createRendererStoreFixture({
      desktopConnection: connection,
      cakeAppearance,
      snapshot,
    });
    closing.push(() => fixture[Symbol.dispose]());
    return fixture.root;
  };
  const before = { theme: "dark", workLogViewMode: "diff" };
  const root = open({
    state: {},
    children: {
      settingsStore: { state: {}, children: { appearance: { state: before, children: {} } } },
    },
  });
  const { appearance } = root.settingsStore;
  // What was the same as Cake follows it.
  expect(appearance.scope).toMatchObject({ scope: "device", own: ["workLogViewMode"] });
  appearance.setTheme("light");
  expect(cakeAppearance.current().appearance.values).toEqual({ theme: "dark" });

  const again = open(JSON.parse(JSON.stringify(toSnapshot(root)))).settingsStore.appearance;
  expect(again.values).toMatchObject({ theme: "light", workLogViewMode: "diff" });
  again.applyOwnAppearance(emptyAppearance);
  expect(again.theme).toBe("dark");
  expect(screen.queryByText("Use Cake’s setting")).toBeNull();
});
