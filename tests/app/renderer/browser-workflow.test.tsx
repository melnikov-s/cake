/** @vitest-environment jsdom */
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ApplicationState,
  type ProjectSettings,
} from "../../../src/contracts/application/application-data";
import type { BrowserMenuAction } from "../../../src/contracts/browser/browser-menu";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserStateSnapshot, Client } from "../../../src/renderer/client/Client";
import { App } from "../../../src/renderer/components/app";
import type { StoreEvent } from "../../../src/renderer/events/StoreEvent";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const sessionId = "browser-session";
const ready: BrowserStateSnapshot = {
  sessionId,
  url: "http://localhost:3000/",
  title: "Local app",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  inspecting: false,
};

function renderBrowser(
  client: TestClientOverrides = {},
  secondary = false,
  browserDefaultUrl?: string,
  secondaryProjectPath = "/project",
) {
  const fixture = createRendererStoreFixture({
    projects: [
      ...(secondaryProjectPath === "/project"
        ? []
        : [
            projectRecord({
              path: secondaryProjectPath,
              settings: {
                ...defaultProjectSettings(),
                browserDefaultUrl: "https://other.example/",
              },
            }),
          ]),
      projectRecord({
        path: "/project",
        name: "Project",
        settings: {
          ...defaultProjectSettings(),
          ...(browserDefaultUrl === undefined ? {} : { browserDefaultUrl }),
        },
      }),
    ],
    sessions: [sessionId, ...(secondary ? ["other-session"] : [])].map((id) =>
      sessionSummary({
        sessionId: id,
        projectPath: id === sessionId ? "/project" : secondaryProjectPath,
        title: id === sessionId ? "Browser task" : "Other task",
      }),
    ),
    client: {
      ...client,
      browser: {
        open: async () => ready,
        updateBounds: async () => ready,
        ...client.browser,
      },
    },
  });
  for (const id of [sessionId, ...(secondary ? ["other-session"] : [])]) {
    const workspace = id === sessionId ? "/project" : secondaryProjectPath;
    fixture.root.sessionRegistry.load(id, workspace);
    applyConversationUpdate(fixture.models.projectConversation(id, workspace), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        sessionId: id,
        sessionFile: `/sessions/${id}.jsonl`,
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
  }
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  fixture.root.sessionLayoutStore.ensureSession(sessionId);
  const view = render(
    <StoreProvider store={fixture.root}>
      <App />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    publishBrowserEvent(event: Extract<StoreEvent, { type: "browser-element-selected" }>) {
      // Native events enter the same real workbench routing used by application-events.ts.
      act(() => fixture.root.projectWorkbenchStore.receive(event));
    },
    /** State the window follows, as after a change here, in another window or by an agent. */
    applyPreferences(preferences: Pick<ApplicationState, "browserHomeUrl" | "browserFavorites">) {
      act(() =>
        fixture.root.settingsStore.applyApplicationState(1, {
          ...defaultApplicationState(),
          ...preferences,
        }),
      );
    },
    setProjectSettings(settings: Partial<ProjectSettings>) {
      act(() => {
        const project = fixture.root.projectCatalogStore.find("/project")!;
        project.settings = { ...project.settings, ...settings };
      });
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
const address = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Browser address" });
beforeEach(() => {
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
});

// These tests cover renderer workflows over a controlled native Browser Client, not Chromium
// navigation, native focus/keyboard capture, or real viewport geometry.
describe("Browser workspace workflow", () => {
  it.each([
    ["http://localhost:5173/start", "http://localhost:5173/start"],
    [undefined, "https://www.google.com/"],
    ["", "https://www.google.com/"],
  ])("passes %j as startup only, never as a navigation request", async (configured, expected) => {
    const open = vi.fn<Client["browser"]["open"]>(async () => ready);
    using fixture = renderBrowser({ browser: { open } }, false, configured);
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(open).toHaveBeenLastCalledWith(
      sessionId,
      undefined,
      expect.objectContaining({ startupUrl: expected }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Main" }));
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls.every(([, url]) => url === undefined)).toBe(true);
  });

  it("starts at the home page for all projects unless the project has its own, and Home returns there", async () => {
    const open = vi.fn<Client["browser"]["open"]>(async () => ready);
    const navigate = vi.fn<Client["browser"]["navigate"]>(async (_id, url) => ({ ...ready, url }));
    using fixture = renderBrowser({ browser: { open, navigate } });
    fixture.applyPreferences({ browserHomeUrl: "https://all.example/" });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(open).toHaveBeenLastCalledWith(
      sessionId,
      undefined,
      expect.objectContaining({ startupUrl: "https://all.example/" }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Home" }));
    await waitFor(() => expect(address().value).toBe("https://all.example/"));
    fixture.setProjectSettings({ browserDefaultUrl: "https://project.example/" });
    // Changing the home page leaves the open page alone.
    expect(navigate).toHaveBeenCalledTimes(1);
    await fixture.user.click(screen.getByRole("button", { name: "Home" }));
    await waitFor(() => expect(address().value).toBe("https://project.example/"));
  });

  it("adds the page to a list, opens favorites from both, and renames, moves and removes them", async () => {
    const navigate = vi.fn<Client["browser"]["navigate"]>(async (_id, url) => ({ ...ready, url }));
    const change = vi.fn<Client["workspaces"]["changeBrowserPreferences"]>(async () =>
      defaultApplicationState(),
    );
    const menu = vi.fn<Client["electron"]["showBrowserMenu"]>();
    using fixture = renderBrowser({
      browser: { navigate },
      workspaces: { changeBrowserPreferences: change },
      electron: { showBrowserMenu: menu },
    });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(screen.queryByRole("list", { name: "Favorites" })).toBeNull();

    menu.mockResolvedValueOnce("favorite-project");
    await fixture.user.click(
      screen.getByRole("button", { name: "Add to favorites or set as home page" }),
    );
    expect(menu.mock.calls[0]![0]).toMatchObject({
      projectName: "Project",
      menu: { _tag: "Page", favorite: { allProjects: false, project: false } },
    });
    await waitFor(() =>
      expect(change.mock.calls[0]?.[0]).toEqual({
        _tag: "AddFavorite",
        scope: "/project",
        favorite: { name: "Local app", url: ready.url },
      }),
    );

    fixture.applyPreferences({
      browserFavorites: [
        { name: "Excalidraw", url: "https://excalidraw.com/" },
        { name: "Docs", url: "https://docs.example/" },
      ],
    });
    fixture.setProjectSettings({ browserFavorites: [{ name: "Local app", url: ready.url }] });
    const bar = within(screen.getByRole("list", { name: "Favorites" }));
    expect(bar.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Excalidraw, All projects",
      "Docs, All projects",
      "Local app, Project",
    ]);
    menu.mockResolvedValueOnce("home-all-projects");
    fireEvent.contextMenu(screen.getByRole("button", { name: "Home" }));
    await waitFor(() =>
      expect(change.mock.calls[1]?.[0]).toEqual({ _tag: "SetHome", scope: null, url: ready.url }),
    );
    await fixture.user.click(bar.getByRole("button", { name: "Excalidraw, All projects" }));
    await waitFor(() => expect(address().value).toBe("https://excalidraw.com/"));

    const choose = async (name: string, action: BrowserMenuAction) => {
      menu.mockResolvedValueOnce(action);
      fireEvent.contextMenu(bar.getByRole("button", { name }));
      await act(async () => undefined);
    };
    await choose("Excalidraw, All projects", "move-scope");
    expect(change.mock.lastCall?.[0]).toEqual({
      _tag: "MoveFavorite",
      scope: null,
      url: "https://excalidraw.com/",
      to: "/project",
      index: 1,
    });
    await choose("Docs, All projects", "move-left");
    expect(change.mock.lastCall?.[0]).toMatchObject({ _tag: "MoveFavorite", to: null, index: 0 });
    await choose("Local app, Project", "remove");
    expect(change.mock.lastCall?.[0]).toMatchObject({ _tag: "RemoveFavorite", scope: "/project" });
    await choose("Docs, All projects", "rename");
    const name = await screen.findByRole("textbox", { name: "Name for Docs" });
    await fixture.user.clear(name);
    await fixture.user.type(name, "Handbook{Enter}");
    expect(change.mock.lastCall?.[0]).toEqual({
      _tag: "RenameFavorite",
      scope: null,
      url: "https://docs.example/",
      name: "Handbook",
    });
    expect(screen.queryByRole("textbox", { name: "Name for Docs" })).toBeNull();
  });

  it("opens a favorite after the home page could not load", async () => {
    const open = vi
      .fn<Client["browser"]["open"]>()
      .mockRejectedValueOnce(new Error("ERR_CONNECTION_REFUSED"))
      .mockImplementationOnce(async (_id, url) => ({ ...ready, url: url! }));
    const updateBounds = async () => ({ ...ready, url: "https://docs.example/" });
    using fixture = renderBrowser({ browser: { open, updateBounds } });
    fixture.applyPreferences({
      browserFavorites: [{ name: "Docs", url: "https://docs.example/" }],
    });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    expect(await screen.findByText("ERR_CONNECTION_REFUSED")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Docs, All projects" }));
    await waitFor(() => expect(address().value).toBe("https://docs.example/"));
    expect(screen.queryByText("ERR_CONNECTION_REFUSED")).toBeNull();
  });

  it("saves a backend preview by its lasting address", async () => {
    const navigate = vi.fn<Client["browser"]["navigate"]>(async (_id, url) => ({ ...ready, url }));
    const change = vi.fn<Client["workspaces"]["changeBrowserPreferences"]>(async () =>
      defaultApplicationState(),
    );
    using fixture = renderBrowser({
      browser: { navigate, preview: async () => "http://preview-1.localhost:4500/" },
      workspaces: { changeBrowserPreferences: change },
      electron: { showBrowserMenu: async () => "favorite-all-projects" },
    });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    await fixture.user.clear(address());
    await fixture.user.type(address(), "backend://localhost:5173/settings{Enter}");
    await waitFor(() => expect(address().value).toBe("http://preview-1.localhost:4500/settings"));
    await fixture.user.click(
      screen.getByRole("button", { name: "Add to favorites or set as home page" }),
    );
    await waitFor(() =>
      expect(change.mock.calls[0]?.[0]).toMatchObject({
        favorite: { url: "backend://localhost:5173/settings" },
      }),
    );
  });

  it("uses each selected project's own default URL", async () => {
    const open = vi.fn<Client["browser"]["open"]>(async (id) => ({ ...ready, sessionId: id }));
    using fixture = renderBrowser(
      { browser: { open } },
      true,
      "https://primary.example/",
      "/other",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open).toHaveBeenLastCalledWith(
      sessionId,
      undefined,
      expect.objectContaining({ startupUrl: "https://primary.example/" }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Search sessions" }));
    await fixture.user.click(screen.getByRole("option", { name: /^Other task / }));
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open).toHaveBeenLastCalledWith(
      "other-session",
      undefined,
      expect.objectContaining({ startupUrl: "https://other.example/" }),
    );
  });

  it("does not present a late native open over another session and restores the original browser deliberately", async () => {
    let finish!: (state: BrowserStateSnapshot) => void;
    const pending = new Promise<BrowserStateSnapshot>((resolve) => {
      finish = resolve;
    });
    const open = vi
      .fn<Client["browser"]["open"]>()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(ready);
    using fixture = renderBrowser({ browser: { open } }, true);
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    await fixture.user.click(screen.getByRole("button", { name: "Search sessions" }));
    await fixture.user.click(screen.getByRole("option", { name: /^Other task / }));
    expect(screen.queryByRole("textbox", { name: "Browser address" })).toBeNull();
    await act(async () => {
      finish({ ...ready, url: "http://localhost:3000/stale" });
      await pending;
    });
    expect(screen.queryByRole("textbox", { name: "Browser address" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Message" })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Search sessions" }));
    await fixture.user.click(screen.getByRole("option", { name: /^Browser task / }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls.map(([id]) => id)).toEqual([sessionId, sessionId]);
    await fixture.user.click(screen.getByRole("button", { name: "Main" }));
    expect(screen.queryByRole("textbox", { name: "Browser address" })).toBeNull();
  });

  it("opens the session's browser, follows host navigation capabilities, and returns to chat", async () => {
    const open = vi.fn<Client["browser"]["open"]>(async () => ready);
    const action = vi
      .fn<Client["browser"]["action"]>()
      .mockResolvedValueOnce({ ...ready, loading: true })
      .mockResolvedValueOnce({ ...ready, canGoBack: true })
      .mockResolvedValueOnce({
        ...ready,
        url: "http://localhost:3000/previous",
        canGoForward: true,
      })
      .mockResolvedValueOnce({ ...ready, canGoBack: true });
    using fixture = renderBrowser({ browser: { open, action } });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(open).toHaveBeenCalledWith(
      sessionId,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Forward" })).toHaveProperty("disabled", true);
    await fixture.user.click(screen.getByRole("button", { name: "Reload" }));
    await fixture.user.click(await screen.findByRole("button", { name: "Stop loading" }));
    await fixture.user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(address().value).toBe("http://localhost:3000/previous"));
    await fixture.user.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(action.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [sessionId, "reload"],
      [sessionId, "stop"],
      [sessionId, "back"],
      [sessionId, "forward"],
    ]);
    await fixture.user.click(screen.getByRole("button", { name: "Main" }));
    expect(screen.queryByRole("textbox", { name: "Browser address" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Message" })).toBeDefined();
  });

  it("adds only the active session's inspected element to the next chat message", async () => {
    const inspect = vi.fn<Client["browser"]["inspect"]>(async () => ({
      ...ready,
      inspecting: true,
    }));
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    using fixture = renderBrowser({ browser: { inspect }, sessionChats: { prompt } });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await fixture.user.click(screen.getByRole("button", { name: "Select an element" }));
    expect(
      screen.getByRole("button", { name: "Select an element" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(inspect).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const selected = {
      type: "browser-element-selected" as const,
      sessionId,
      url: "http://localhost:3000/settings",
      tagName: "button",
      selector: "#save",
      outerHTML: '<button id="save">Save</button>',
      text: "Save",
    };
    fixture.publishBrowserEvent({ ...selected, sessionId: "other-session", selector: "#other" });
    expect(screen.queryByRole("button", { name: /#other/ })).toBeNull();
    fixture.publishBrowserEvent(selected);
    expect(screen.getByRole("button", { name: /#save/ })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Select an element" }).getAttribute("aria-pressed"),
    ).toBe("false");
    await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Fix this button");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId,
          text: "Fix this button",
          attachments: [
            {
              kind: "browser",
              name: "#save",
              url: selected.url,
              tagName: selected.tagName,
              selector: selected.selector,
              outerHTML: selected.outerHTML,
              text: selected.text,
            },
          ],
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(screen.queryByRole("button", { name: /#save/ })).toBeNull();
  });

  it("keeps an open failure visible and permits a deliberate retry from chat", async () => {
    const open = vi
      .fn<Client["browser"]["open"]>()
      .mockRejectedValueOnce(new Error("Native browser unavailable"))
      .mockResolvedValueOnce(ready);
    using fixture = renderBrowser({ browser: { open } });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    expect(await screen.findByText("Native browser unavailable")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Main" }));
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await waitFor(() => expect(address().value).toBe(ready.url));
    expect(screen.queryByText("Native browser unavailable")).toBeNull();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("navigates typed addresses and resolves backend preview paths through the native service", async () => {
    const navigate = vi.fn<Client["browser"]["navigate"]>(async (_id, url) => ({
      ...ready,
      url,
      canGoBack: true,
    }));
    const preview = vi.fn<Client["browser"]["preview"]>(async () => "http://127.0.0.1:4500/proxy/");
    using fixture = renderBrowser({ browser: { navigate, preview } });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await fixture.user.clear(address());
    await fixture.user.type(address(), "http://localhost:5173/settings{Enter}");
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        sessionId,
        "http://localhost:5173/settings",
        expect.any(Object),
      ),
    );
    expect(address().value).toBe("http://localhost:5173/settings");
    await fixture.user.clear(address());
    await fixture.user.type(address(), "backend://localhost:5173/settings?tab=account#save{Enter}");
    await waitFor(() =>
      expect(address().value).toBe("http://127.0.0.1:4500/proxy/settings?tab=account#save"),
    );
    expect(preview).toHaveBeenCalledWith(
      sessionId,
      5173,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(navigate).toHaveBeenLastCalledWith(
      sessionId,
      "http://127.0.0.1:4500/proxy/settings?tab=account#save",
      expect.any(Object),
    );
  });

  it("shows native service errors and rejects invalid backend preview addresses before navigation", async () => {
    const navigate = vi.fn<Client["browser"]["navigate"]>(async () => {
      throw new Error("Preview server refused connection");
    });
    const preview = vi.fn<Client["browser"]["preview"]>();
    using fixture = renderBrowser({ browser: { navigate, preview } });
    await fixture.user.click(screen.getByRole("button", { name: "Browser" }));
    await fixture.user.clear(address());
    await fixture.user.type(address(), "http://localhost:5173/{Enter}");
    expect(await screen.findByText("Preview server refused connection")).toBeDefined();
    await fixture.user.clear(address());
    await fixture.user.type(address(), "backend://example.com:5173/{Enter}");
    expect(
      await screen.findByText("Backend previews require backend://localhost:<port>/"),
    ).toBeDefined();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
  });
});
