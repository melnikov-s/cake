/** @vitest-environment jsdom */
import { virtualTimers, restoreTimers } from "./virtual-timers";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { applySnapshot, toSnapshot } from "r-state-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    media: query,
    matches: query === "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  restoreTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const names = ["alpha", "beta", "gamma", "delta"];
/** Longer than the pause that ends a walk, to observe that nothing opens. */
const pastSettling = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
const waitFor = <A,>(check: () => A) => vi.waitFor(check);

/** Recents read alpha, beta, gamma, delta from the top, with alpha open. */
function renderRecents(
  client: Parameters<typeof renderAppShellNavigation>[0] = {},
  options: Parameters<typeof renderAppShellNavigation>[1] = {},
) {
  virtualTimers();
  const fixture = renderAppShellNavigation(client, {
    names,
    history: names.toReversed(),
    ...options,
  });
  const { root } = fixture;
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
  const order = () => root.projectRailStore.recents.map((row) => row.sessionId);
  const open = () => root.appShellStore.activeConversation?.sessionId;
  const highlighted = () =>
    within(screen.getByRole("navigation", { name: "Projects and global utilities" }))
      .getAllByRole("button", { current: "page" })
      .map((button) => button.getAttribute("aria-label"));
  /** Presses and releases Shift each time, as separate deliberate steps. */
  const press = (key: "ArrowUp" | "ArrowDown", times = 1) =>
    user.keyboard(`{Shift>}{${key}}{/Shift}`.repeat(times));
  const composer = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: /^Message/ });
  const stepTo = async (key: "ArrowUp" | "ArrowDown", sessionId: string) => {
    await press(key);
    await waitFor(() => expect(open()).toBe(sessionId));
    await waitFor(() => expect(root.recentNavigationStore.target).toBeUndefined());
  };
  const start = async () => {
    await waitFor(() => expect(open()).toBe("alpha"));
    act(() => composer().focus());
    expect(order()).toEqual(names);
  };
  return Object.assign(fixture, {
    user,
    order,
    open,
    highlighted,
    press,
    composer,
    stepTo,
    start,
    label: (name: string) => `Open ${name} conversation in ${name}`,
  });
}

describe("Stepping through Recents", () => {
  it("opens each item in the displayed order, stops at both ends, and promotes only on typing", async () => {
    using f = renderRecents();
    await f.start();
    await f.press("ArrowUp");
    await pastSettling();
    expect(f.open()).toBe("alpha");
    for (const name of ["beta", "gamma", "delta"]) {
      await f.stepTo("ArrowDown", name);
      expect(f.highlighted()).toEqual([f.label(name)]);
      expect(f.order()).toEqual(names);
    }
    await f.press("ArrowDown");
    await pastSettling();
    expect(f.open()).toBe("delta");
    await f.stepTo("ArrowUp", "gamma");
    expect(f.order()).toEqual(names);
    await waitFor(() => expect(document.activeElement).toBe(f.composer()));
    await f.user.keyboard("h");
    expect(f.composer().value).toBe("h");
    expect(f.order()).toEqual(["gamma", "alpha", "beta", "delta"]);
  });

  it("leaves Shift+arrows to text selection while a draft is being edited", async () => {
    using f = renderRecents();
    await f.start();
    await f.user.keyboard("draft");
    for (const key of ["ArrowUp", "ArrowDown"])
      expect(fireEvent.keyDown(f.composer(), { key, shiftKey: true })).toBe(true);
    expect(f.root.recentNavigationStore.target).toBeUndefined();
    await pastSettling();
    expect(f.open()).toBe("alpha");
  });

  it("keeps stepping past a conversation with a written draft, and typing continues that draft", async () => {
    using f = renderRecents();
    f.root.sessionRegistry
      .findSession("beta")!
      .conversationSessionStore.chatStore.setDraft("Half a tho");
    await f.start();
    await f.stepTo("ArrowDown", "beta");
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).not.toBe(f.composer());
    await f.stepTo("ArrowDown", "gamma");
    await f.stepTo("ArrowUp", "beta");
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(f.order()).toEqual(names);
    await f.user.keyboard("ught");
    expect(f.composer().value).toBe("Half a thought");
    expect(document.activeElement).toBe(f.composer());
    expect(f.order()).toEqual(["beta", "alpha", "gamma", "delta"]);
  });

  it("steps through a conversation in Browser Mode and back into it", async () => {
    const browserState = (sessionId: string) => ({
      sessionId,
      url: "https://example.com/",
      title: "Example",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      inspecting: false,
    });
    using f = renderRecents({
      browser: {
        open: async (sessionId) => browserState(sessionId),
        updateBounds: async ({ sessionId }) => browserState(sessionId),
      },
    });
    await f.start();
    const address = () => screen.queryByRole("textbox", { name: "Browser address" });
    await f.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address()).not.toBeNull());
    act(() => f.composer().focus());
    await f.stepTo("ArrowDown", "beta");
    expect(address()).toBeNull();
    await f.stepTo("ArrowUp", "alpha");
    await waitFor(() => expect(address()).not.toBeNull());
    expect(f.highlighted()).toEqual([f.label("alpha")]);
    await waitFor(() => expect(document.activeElement).toBe(f.composer()));
    await f.stepTo("ArrowDown", "beta");
    expect(f.order()).toEqual(names);
  });

  it("promotes on sending and on clicking into the conversation", async () => {
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    using f = renderRecents({ sessionChats: { prompt } });
    f.root.sessionRegistry
      .findSession("gamma")!
      .conversationSessionStore.chatStore.setDraft("Saved earlier");
    await f.start();
    await f.stepTo("ArrowDown", "beta");
    await f.stepTo("ArrowDown", "gamma");
    expect(f.order()).toEqual(names);
    // A bare click event has no pointer press, so only the send itself can promote.
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(f.order()).toEqual(["gamma", "alpha", "beta", "delta"]);
    act(() => f.composer().focus());
    await f.stepTo("ArrowDown", "alpha");
    await f.stepTo("ArrowDown", "beta");
    expect(f.order()).toEqual(["gamma", "alpha", "beta", "delta"]);
    await f.user.click(document.querySelector('[data-slot="chat"] .transcript')!);
    expect(f.order()).toEqual(["beta", "gamma", "alpha", "delta"]);
  });

  it("does not promote on focus, scrolling, bare or navigation keys, or background activity", async () => {
    using f = renderRecents();
    await f.start();
    await f.stepTo("ArrowDown", "beta");
    await f.stepTo("ArrowDown", "gamma");
    const chat = document.querySelector<HTMLElement>('[data-slot="chat"]')!;
    fireEvent.wheel(chat, { deltaY: -40 });
    await f.user.keyboard("{Shift}{ArrowUp}{ArrowDown}{Escape}");
    act(() => f.composer().blur());
    act(() => f.composer().focus());
    act(() => {
      for (const id of ["gamma", "delta"]) {
        const session = f.models.sessionCatalog.find(id)!;
        session.running = true;
        session.unread = true;
        session.title = `${id} finished in the background`;
      }
    });
    await f.publishHydrated("gamma");
    expect(f.order()).toEqual(names);
    // Leaving for Settings and returning does not turn the next key into a promotion.
    await f.user.click(screen.getByRole("button", { name: "Settings" }));
    await f.user.click(screen.getByRole("button", { name: "Back to chat" }));
    act(() => f.composer().focus());
    await f.user.keyboard("{Shift}");
    expect(f.open()).toBe("gamma");
    expect(f.order()).toEqual(names);
  });

  it("starts at the first item from a conversation outside the list", async () => {
    using f = renderRecents();
    await f.start();
    await f.user.click(screen.getByRole("button", { name: "Open Cake Chat" }));
    const chat = await screen.findByRole("combobox", { name: "Message Cake Chat" });
    await waitFor(() => expect(document.activeElement).toBe(chat));
    const global = f.open();
    await f.press("ArrowUp");
    await pastSettling();
    expect(f.open()).toBe(global);
    await f.press("ArrowDown");
    // The highlight leaves Cake Chat before the item opens.
    expect(f.highlighted()).toEqual([f.label("alpha")]);
    await waitFor(() => expect(f.open()).toBe("alpha"));
    expect(f.order()).toEqual(names);
  });

  it("skips removed items and treats a removed open item as outside the list", async () => {
    using f = renderRecents();
    await f.start();
    act(() => f.root.appShellStore.removeRecent("beta"));
    await f.stepTo("ArrowDown", "gamma");
    act(() => f.root.appShellStore.removeRecent("gamma"));
    await waitFor(() => expect(document.activeElement).toBe(f.composer()));
    await f.press("ArrowUp");
    await pastSettling();
    expect(f.open()).toBe("gamma");
    await f.stepTo("ArrowDown", "alpha");
    expect(f.order()).toEqual(["alpha", "delta"]);
  });

  it("steps onto a Project Chat like any other item", async () => {
    using f = renderRecents();
    await f.start();
    const chatId = `project-chat:${"c".repeat(64)}`;
    const [global] = toSnapshot(f.models.cakeChatCatalog).sessions!;
    act(() =>
      applySnapshot(f.models.cakeChatCatalog, {
        loaded: true,
        sessions: [
          global!,
          { ...global!, sessionId: chatId, title: "gamma", projectPath: "/gamma" },
        ],
      }),
    );
    await act(async () => void (await f.root.navigationStore.openProjectChat("/gamma")));
    await act(async () => void (await f.root.navigationStore.openSession("alpha")));
    const order = ["alpha", chatId, "beta", "gamma", "delta"];
    expect(f.order()).toEqual(order);
    act(() => f.composer().focus());
    await f.press("ArrowDown");
    expect(f.highlighted()).toEqual(["Open Project Chat for gamma"]);
    await waitFor(() => expect(f.open()).toBe(chatId));
    await f.publishCakeChatProjection(chatId, [], "Snapshot");
    await waitFor(() => expect(document.activeElement).toBe(f.composer()));
    await f.stepTo("ArrowDown", "beta");
    expect(f.order()).toEqual(order);
  });

  it("promotes an item opened by clicking it, including the one stepping left open", async () => {
    using f = renderRecents();
    await f.start();
    await f.stepTo("ArrowDown", "beta");
    await f.user.click(screen.getByRole("button", { name: f.label("beta") }));
    expect(f.order()).toEqual(["beta", "alpha", "gamma", "delta"]);
    await f.user.click(screen.getByRole("button", { name: f.label("delta") }));
    await waitFor(() => expect(f.order()).toEqual(["delta", "beta", "alpha", "gamma"]));
  });
});

describe("Opening only the item the user stops on", () => {
  /** Cold integration sessions: opening one downloads its history and starts remote work. */
  function renderIntegration(open: Client["projectSessions"]["open"] = async () => undefined) {
    const opens = vi.fn(open);
    const lookups = vi.fn<(sessionId: string) => void>();
    const f = renderRecents(
      {
        projectSessions: { open: opens },
        integrationPlugins: {
          list: async () => [
            { id: "pi", name: "Pi", builtin: true },
            { id: "scripted", name: "Scripted", builtin: false, capabilities: { tools: true } },
          ],
        },
      },
      { integration: "scripted", unhydratedIds: ["beta", "gamma", "delta"] },
    );
    const lookup = f.root.sessionCatalogStore.lookup.bind(f.root.sessionCatalogStore);
    vi.spyOn(f.root.sessionCatalogStore, "lookup").mockImplementation((sessionId) => {
      lookups(sessionId);
      return lookup(sessionId);
    });
    return Object.assign(f, {
      async startCounting() {
        await act(() => f.root.modelCatalogStore.integrations.load());
        await f.start();
        opens.mockClear();
        lookups.mockClear();
      },
      opened: () => opens.mock.calls.map(([request]) => request.sessionId),
      lookedUp: () => lookups.mock.calls.map(([sessionId]) => sessionId),
    });
  }

  it("moves the highlight at once on quick presses and opens one session", async () => {
    using f = renderIntegration();
    await f.startCounting();
    await f.press("ArrowDown", 3);
    expect(f.highlighted()).toEqual([f.label("delta")]);
    expect(f.open()).toBe("alpha");
    expect(f.opened()).toEqual([]);
    await waitFor(() => expect(f.open()).toBe("delta"));
    await pastSettling();
    expect(f.opened()).toEqual(["delta"]);
    expect(f.lookedUp()).toEqual(["delta"]);
    expect(f.order()).toEqual(names);
  });

  it("opens nothing while the key is held, even after Shift lifts first", async () => {
    using f = renderIntegration();
    await f.startCounting();
    const hold = (repeat: boolean, shiftKey = true) =>
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", shiftKey, repeat });
    hold(false);
    await pastSettling();
    expect(f.highlighted()).toEqual([f.label("beta")]);
    hold(true);
    await pastSettling();
    expect(f.opened()).toEqual([]);
    fireEvent.keyUp(document.activeElement!, { key: "Shift" });
    // The rest of the held key is not a plain arrow for the transcript.
    expect(hold(true, false)).toBe(false);
    expect(f.highlighted()).toEqual([f.label("gamma")]);
    fireEvent.keyUp(document.activeElement!, { key: "ArrowDown" });
    await waitFor(() => expect(f.open()).toBe("gamma"));
    expect(f.opened()).toEqual(["gamma"]);
  });

  it("opens nothing when the walk returns to the open conversation", async () => {
    using f = renderIntegration();
    await f.startCounting();
    await f.press("ArrowDown", 2);
    await f.press("ArrowUp", 2);
    expect(f.highlighted()).toEqual([f.label("alpha")]);
    await pastSettling();
    expect(f.opened()).toEqual([]);
    expect(f.lookedUp()).toEqual([]);
  });

  it("never lets a slow earlier open replace a later choice", async () => {
    let finishBeta!: () => void;
    using f = renderIntegration((request) =>
      request.sessionId === "beta"
        ? new Promise<void>((resolve) => (finishBeta = resolve))
        : Promise.resolve(),
    );
    await f.startCounting();
    await f.press("ArrowDown");
    await waitFor(() => expect(f.opened()).toEqual(["beta"]));
    // Beta is still loading when the user moves on, and lands before gamma starts opening.
    await f.press("ArrowDown");
    await act(async () => finishBeta());
    expect(f.open()).toBe("alpha");
    expect(f.highlighted()).toEqual([f.label("gamma")]);
    await waitFor(() => expect(f.open()).toBe("gamma"));
    await pastSettling();
    expect(f.open()).toBe("gamma");
    expect(f.opened()).toEqual(["beta", "gamma"]);
    expect(f.order()).toEqual(names);
  });

  it("gives way to a click made before the highlighted item opens", async () => {
    using f = renderIntegration();
    await f.startCounting();
    await f.press("ArrowDown");
    await f.user.click(screen.getByRole("button", { name: f.label("delta") }));
    await waitFor(() => expect(f.open()).toBe("delta"));
    await pastSettling();
    expect(f.opened()).toEqual(["delta"]);
    expect(f.order()).toEqual(["delta", "alpha", "beta", "gamma"]);
  });

  it("returns the highlight when an item cannot be opened", async () => {
    using f = renderIntegration(async () => {
      throw new Error("Remote history is unavailable");
    });
    await f.startCounting();
    await f.press("ArrowDown");
    await waitFor(() => expect(f.opened()).toEqual(["beta"]));
    await waitFor(() => expect(f.highlighted()).toEqual([f.label("alpha")]));
    expect(f.open()).toBe("alpha");
    expect(f.order()).toEqual(names);
  });
});
