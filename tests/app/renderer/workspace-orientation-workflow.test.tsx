/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { toSnapshot, type StoreSnapshot } from "r-state-tree";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  keepDeviceWorkspaceVisibility,
  withDeviceWorkspaceVisibility,
} from "../../../src/renderer/persistence/device-workspace-visibility";
import { observeWindowOrientation } from "../../../src/renderer/observers/window-orientation";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

const upright = [834, 1194] as const;
const sideways = [1194, 834] as const;

function setSize([width, height]: readonly [number, number]) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
}
const resize = (size: readonly [number, number]) =>
  act(() => {
    setSize(size);
    window.dispatchEvent(new Event("resize"));
  });

/** Answers the app's media queries from the window's current size. */
function use(device: "touch" | "mac", size: readonly [number, number]) {
  if (device === "touch") document.documentElement.dataset.host = "browser";
  setSize(size);
  const matches = (media: string) =>
    media.split(", ").some((query) => {
      if (query === "(hover: none)" || query === "(any-pointer: coarse)") return device === "touch";
      if (query === "(orientation: portrait)") return innerHeight >= innerWidth;
      if (query === "(max-width: 620px)") return innerWidth <= 620;
      if (query === "(max-width: 1000px) and (max-height: 500px)")
        return innerWidth <= 1000 && innerHeight <= 500;
      if (query === "(width < 700px)") return innerWidth < 700;
      return false;
    });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return matches(media);
    },
    addEventListener() {},
    removeEventListener() {},
  }));
}

function openApp(device: "touch" | "mac", snapshot?: StoreSnapshot) {
  const app = renderAppShellNavigation({}, { browserHost: device === "touch", snapshot });
  let stop = () => {};
  act(() => {
    stop = observeWindowOrientation(app.root);
  });
  return {
    ...app,
    [Symbol.dispose]() {
      stop();
      app[Symbol.dispose]();
    },
  };
}
const open = () => screen.queryByRole("complementary", { name: "Workspace" }) !== null;
const toggle = (app: ReturnType<typeof openApp>) =>
  app.user.click(screen.getByRole("button", { name: /^(Open|Close) Workspace$/ }));
const saved = (app: ReturnType<typeof openApp>): StoreSnapshot =>
  JSON.parse(JSON.stringify(toSnapshot(app.root)));

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.host;
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe.each(["touch", "mac"] as const)("the Workspace by orientation (%s)", (device) => {
  it("keeps one state for each orientation, also after a restart", async () => {
    use(device, upright);
    let snapshot: StoreSnapshot;
    {
      using app = openApp(device);
      expect(open()).toBe(true);
      await toggle(app);
      expect(open()).toBe(false);
      resize(sideways);
      expect(open()).toBe(true);
      resize(upright);
      expect(open()).toBe(false);
      snapshot = saved(app);
      cleanup();
    }
    {
      using app = openApp(device, snapshot);
      expect(open()).toBe(false);
      resize(sideways);
      expect(open()).toBe(true);
      // The other way around.
      await toggle(app);
      resize(upright);
      await toggle(app);
      expect(open()).toBe(true);
      snapshot = saved(app);
      cleanup();
    }
    use(device, sideways);
    using _app = openApp(device, snapshot);
    expect(open()).toBe(false);
    resize(upright);
    expect(open()).toBe(true);
  });

  it.each([true, false])(
    "starts both orientations with an earlier saved state (%s)",
    async (visible) => {
      use(device, upright);
      using app = openApp(device, {
        state: {},
        children: {
          workspaceNavigatorStore: { state: { accessoryVisible: visible }, children: {} },
        },
      });
      expect(open()).toBe(visible);
      resize(sideways);
      expect(open()).toBe(visible);
      await toggle(app);
      resize(upright);
      expect(open()).toBe(visible);
      expect(saved(app).children?.workspaceNavigatorStore).not.toHaveProperty(
        "state.accessoryVisible",
      );
    },
  );
});

it("does not take the on-screen keyboard for a turned device", async () => {
  use("touch", upright);
  using app = openApp("touch");
  await toggle(app);
  await app.user.click(screen.getByRole("combobox", { name: /^Message/ }));
  resize([834, 700]);
  expect(open()).toBe(false);
  // Turned while the keyboard is open.
  resize([1194, 420]);
  expect(open()).toBe(true);
  resize(sideways);
  expect(open()).toBe(true);
  resize(upright);
  resize([834, 700]);
  resize(upright);
  expect(open()).toBe(false);
});

it("follows a desktop window that only gets lower while the user writes", async () => {
  use("mac", [1000, 1100]);
  using app = openApp("mac");
  await toggle(app);
  await app.user.click(screen.getByRole("combobox", { name: /^Message/ }));
  resize([1000, 800]);
  expect(open()).toBe(true);
});

it("keeps one state on a phone, whichever way it is held", async () => {
  use("touch", [390, 844]);
  using app = openApp("touch");
  await toggle(app);
  resize([844, 390]);
  expect(open()).toBe(false);
  await toggle(app);
  resize([390, 844]);
  expect(open()).toBe(true);
});

it("starts a new tab as this browser left the Workspace, but reloads a tab with its own state", async () => {
  use("touch", upright);
  let reloaded: StoreSnapshot;
  {
    using app = openApp("touch");
    const stop = keepDeviceWorkspaceVisibility(app.root.workspaceNavigatorStore, localStorage);
    await toggle(app);
    reloaded = saved(app);
    stop();
    act(() => app.root.workspaceNavigatorStore.togglePane());
    cleanup();
  }
  expect(withDeviceWorkspaceVisibility(reloaded, localStorage)).toBe(reloaded);
  using _app = openApp("touch", withDeviceWorkspaceVisibility(undefined, localStorage));
  expect(open()).toBe(false);
  resize(sideways);
  expect(open()).toBe(true);
});

it("ignores a damaged device record", () => {
  localStorage.setItem("cake.browser.workspace-visibility.v1", "{");
  expect(withDeviceWorkspaceVisibility(undefined, localStorage)).toBeUndefined();
});
