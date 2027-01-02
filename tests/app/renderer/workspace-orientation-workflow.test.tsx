/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  keepDeviceWorkspaceVisibility,
  withDeviceWorkspaceVisibility,
} from "../../../src/renderer/persistence/device-workspace-visibility";
import { observeWindowOrientation } from "../../../src/renderer/observers/window-orientation";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import { WorkspaceTabBar } from "../../../src/renderer/components/workspace-tab-bar";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { editorLease, renderEmbeddedEditor } from "./embedded-editor-workflow-fixture";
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

describe("the Workspace beside the chat on the Mac", () => {
  const device = "mac";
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

/** The top bar of a touch screen held upright. */
const views = () => screen.queryByRole("group", { name: "Views" });
const view = (name: RegExp) => within(views()!).getByRole("button", { name });
const shownView = () =>
  within(views()!)
    .getAllByRole("button", { pressed: true })
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);
/** The list that the Workspace shows, in its panel or as a tab. */
const list = () =>
  screen.queryByRole("searchbox", { name: "Search to-dos" })
    ? "to-dos"
    : screen.queryByRole("region", { name: "All Sessions" })
      ? "sessions"
      : undefined;
const workspaceButton = () => screen.queryByRole("button", { name: /^(Open|Close) Workspace$/ });

describe("a tablet", () => {
  it("has tabs upright, and its panel as it was left there sideways", async () => {
    use("touch", sideways);
    let snapshot: StoreSnapshot;
    {
      using app = openApp("touch");
      expect(views()).toBeNull();
      expect(list()).toBe("to-dos");
      resize(upright);
      // Upright starts with the chat, without a panel or a button for one.
      expect(shownView()).toEqual(["Chat"]);
      expect(open()).toBe(false);
      expect(workspaceButton()).toBeNull();
      await app.user.click(view(/^All Sessions,/));
      expect(list()).toBe("sessions");
      resize(sideways);
      expect(list()).toBe("to-dos");
      await toggle(app);
      resize(upright);
      expect(list()).toBe("sessions");
      await app.user.click(view(/^Chat$/));
      expect(open()).toBe(false);
      snapshot = saved(app);
      cleanup();
    }
    use("touch", sideways);
    using _app = openApp("touch", snapshot);
    expect(open()).toBe(false);
    resize(upright);
    expect(shownView()).toEqual(["Chat"]);
  });

  it("keeps the message, and the chat behind another tab out of reach", async () => {
    use("touch", upright);
    using app = openApp("touch");
    const composer = screen.getByRole<HTMLTextAreaElement>("combobox", { name: /^Message/ });
    await app.user.type(composer, "Half a thought");
    await app.user.click(view(/^To-dos/));
    expect(composer.closest("[inert]")).not.toBeNull();
    resize(sideways);
    expect(composer.closest("[inert]")).toBeNull();
    resize(upright);
    await app.user.click(view(/^Chat$/));
    // The same element: a recording or a widget in the chat would still run.
    expect(screen.getByRole("combobox", { name: /^Message/ })).toBe(composer);
    expect(composer.value).toBe("Half a thought");
    expect(composer.closest("[inert]")).toBeNull();
  });

  it("does not take the on-screen keyboard for a turned device", async () => {
    use("touch", upright);
    using app = openApp("touch");
    await app.user.click(screen.getByRole("combobox", { name: /^Message/ }));
    resize([834, 700]);
    expect(shownView()).toEqual(["Chat"]);
    // Turned while the keyboard is open.
    resize([1194, 420]);
    expect(views()).toBeNull();
    expect(open()).toBe(true);
    resize(sideways);
    expect(open()).toBe(true);
    resize(upright);
    resize([834, 700]);
    resize(upright);
    expect(shownView()).toEqual(["Chat"]);
  });

  it("shows a conversation chosen in the menu or a list in the Chat tab", async () => {
    use("touch", upright);
    using app = openApp("touch");
    await app.user.click(view(/^All Sessions,/));
    await app.user.click(screen.getByRole("button", { name: "Open navigation" }));
    await app.user.click(screen.getByRole("button", { name: "Open Cake Chat" }));
    expect(shownView()).toEqual(["Chat"]);
    await app.user.click(view(/^All Sessions,/));
    await app.user.click(
      within(screen.getByRole("region", { name: "All Sessions" })).getAllByText(
        "beta conversation",
      )[0]!,
    );
    expect(shownView()).toEqual(["Chat"]);
    await waitFor(() => expect(app.root.appShellStore.activeConversation?.sessionId).toBe("beta"));
  });
});

it("opens VS Code from the tabs of an upright tablet, and comes back", async () => {
  use("touch", upright);
  using app = renderEmbeddedEditor(
    { vscode: { open: async () => editorLease("a") } },
    { browserHost: true, editorAvailable: true },
  );
  let stop = () => {};
  act(() => {
    stop = observeWindowOrientation(app.root);
  });
  const tools = () => screen.queryAllByRole("button", { name: /^(Terminal|Side chats)/ });
  expect(tools()).toHaveLength(2);
  expect(tools().every((tool) => tool.closest('[data-slot="chat-header"]'))).toBe(true);
  await app.user.click(view(/^VS Code$/));
  await waitFor(() => expect(shownView()).toEqual(["VS Code"]));
  // They belong to the chat.
  expect(tools()).toEqual([]);
  // The editor has the whole screen, without a switcher or a chat beside it.
  expect(screen.queryByRole("group", { name: "Conversation workspace" })).toBeNull();
  expect(screen.queryByRole("complementary", { name: /companion/ })).toBeNull();
  await app.user.click(view(/^To-dos/));
  expect(shownView()).toEqual(["To-dos"]);
  expect(open()).toBe(true);
  await app.user.click(view(/^VS Code$/));
  expect(open()).toBe(false);
  expect(shownView()).toEqual(["VS Code"]);
  await app.user.click(view(/^Chat$/));
  await waitFor(() => expect(shownView()).toEqual(["Chat"]));
  expect(screen.getByRole("combobox", { name: /^Message/ })).toBeTruthy();
  stop();
});

it("follows a desktop window that only gets lower while the user writes", async () => {
  use("mac", [1000, 1100]);
  using app = openApp("mac");
  await toggle(app);
  await app.user.click(screen.getByRole("combobox", { name: /^Message/ }));
  resize([1000, 800]);
  expect(open()).toBe(true);
});

it("shows from the Chat tab that a to-do needs the user and that sessions work", () => {
  use("touch", upright);
  const todo = (id: number, needsAttention: boolean) => ({
    id: `00000000-0000-4000-8000-00000000000${id}`,
    title: `To-do ${id}`,
    description: "",
    status: "",
    state: "open" as const,
    revision: 0,
    associations: [],
    needsAttention,
  });
  using fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/work" }),
        todos: { ...emptyProjectTodos(), items: [todo(1, true), todo(2, false)] },
      },
    ],
    sessions: ["one", "two"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/work", running: true }),
    ),
  });
  let stop = () => {};
  act(() => {
    stop = observeWindowOrientation(fixture.root);
  });
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceTabBar />
    </StoreProvider>,
  );
  expect(shownView()).toEqual(["Chat"]);
  expect(view(/^To-dos/).getAttribute("aria-label")).toBe("To-dos 2, 1 needs you");
  expect(view(/^All Sessions/).getAttribute("aria-label")).toBe(
    "All Sessions, 2 running, 0 unread",
  );
  stop();
});

it("keeps one view on a phone, whichever way it is held", async () => {
  use("touch", [390, 844]);
  using app = openApp("touch");
  await app.user.click(view(/^All Sessions,/));
  resize([844, 390]);
  expect(views()).toBeNull();
  expect(list()).toBe("sessions");
  await toggle(app);
  resize([390, 844]);
  expect(shownView()).toEqual(["Chat"]);
});

it("starts a new tab as this browser left the panel, but reloads a tab with its own state", async () => {
  use("touch", sideways);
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
});

it("starts both orientations with the list that an earlier Cake showed", () => {
  use("touch", sideways);
  using _app = openApp("touch", {
    state: {},
    children: { workspaceNavigatorStore: { state: { mode: "sessions" }, children: {} } },
  });
  expect(list()).toBe("sessions");
});

it("ignores a damaged device record", () => {
  localStorage.setItem("cake.browser.workspace-visibility.v1", "{");
  expect(withDeviceWorkspaceVisibility(undefined, localStorage)).toBeUndefined();
});
