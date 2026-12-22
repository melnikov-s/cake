/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { applySnapshot, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";
import { inMessage } from "./message-queries";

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settings = () => screen.getByRole("button", { name: "Settings" });
const openLibrary = async (user: ReturnType<typeof renderAppShellNavigation>["user"]) => {
  await user.click(
    within(screen.getByRole("navigation", { name: "Projects and global utilities" })).getByRole(
      "button",
      { name: "Artifacts" },
    ),
  );
};
const sessionButton = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^${name} conversation `) });
const cakeChatButton = () => screen.getByRole("button", { name: "Open Cake Chat" });
const expectProjectChat = async (name: string) => {
  expect(await screen.findByPlaceholderText(`Ask Cake to work in ${name}…`)).toBeDefined();
};
const expectCakeChat = async () => {
  expect(await screen.findByRole("combobox", { name: "Message Cake Chat" })).toBeDefined();
};

function registerLocalChats(fixture: ReturnType<typeof renderAppShellNavigation>) {
  const global = toSnapshot(fixture.models.cakeChatCatalog).sessions![0]!;
  act(() =>
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [
        global,
        ...["alpha", "beta"].map((name, index) => ({
          ...global,
          sessionId: `project-chat:${(index === 0 ? "a" : "b").repeat(64)}`,
          title: name,
          projectPath: `/${name}`,
        })),
      ],
    }),
  );
  return `project-chat:${"b".repeat(64)}`;
}

async function selectProjectSession(
  fixture: ReturnType<typeof renderAppShellNavigation>,
  sessionId: string,
) {
  await fixture.selectSession(sessionId);
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId,
    }),
  );
  await screen.findByRole("combobox", { name: "Message" });
}

// The artifact browser exposes the shell's conversation history; workbench Back/Forward
// first traverses pane-local history (covered by project-navigation/workbench workflows).
describe("App shell navigation workflow", () => {
  it("keeps visited sessions in MRU order across background activity, history traversal and reload", async () => {
    let snapshot: StoreSnapshot;
    {
      using fixture = renderAppShellNavigation();
      const { root, models } = fixture;
      act(() => {
        models.sessionCatalog.find("alpha")!.title = "V2 Architecture";
        models.sessionCatalog.find("gamma")!.purpose = "delegated";
        for (const id of ["alpha", "beta", "gamma"]) root.navigationStore.selectProjectSession(id);
      });
      const ids = () => root.projectRailStore.recents.map((row) => row.sessionId);
      expect(ids()).toEqual(["beta", "alpha"]);
      const recents = within(screen.getByRole("region", { name: "Recents" }));
      const button = recents.getByRole("button", { name: "Open V2 Architecture in alpha" });
      const badge = within(button).getByText("VA");
      expect(button.querySelector('[data-slot="avatar"]')).not.toBeNull();
      const color = badge.style.backgroundColor;
      expect(color).toBeTruthy();
      act(() => {
        models.sessionCatalog.find("alpha")!.running = true;
        models.sessionCatalog.find("beta")!.unread = true;
        models.sessionCatalog.find("alpha")!.title = "V2 Architecture follow-up";
      });
      expect(ids()).toEqual(["beta", "alpha"]);
      expect(within(button).getByRole("img", { name: "Running" })).toBeDefined();
      expect(recents.getByRole("img", { name: "Ready, unread" })).toBeDefined();
      expect(badge.style.backgroundColor).not.toBe(color);
      await fixture.user.click(cakeChatButton());
      await expectCakeChat();
      expect(ids()).toEqual(["beta", "alpha"]);
      expect(root.appShellStore.recentVisits.map((visit) => visit.sessionId)).toEqual(ids());
      await fixture.user.click(button);
      await waitFor(() => expect(ids()).toEqual(["alpha", "beta"]));
      await fixture.pressHistory("back");
      // Pane-local traversal visits the delegated session without ranking it.
      await waitFor(() => expect(root.appShellStore.activeConversation?.sessionId).toBe("gamma"));
      expect(ids()).toEqual(["alpha", "beta"]);
      await fixture.pressHistory("back");
      await waitFor(() => expect(ids()).toEqual(["beta", "alpha"]));
      snapshot = toSnapshot(root)!;
    }
    using restored = renderAppShellNavigation({}, { snapshot });
    expect(restored.root.projectRailStore.recents.map((row) => row.sessionId)).toContain("alpha");
    await restored.publishResolved("alpha");
    expect(restored.root.projectRailStore.recents.map((row) => row.sessionId)).not.toContain(
      "alpha",
    );
  });

  it("skips legacy Cake Chat visits before applying the Recents limit", () => {
    const recentVisits = ["beta", CAKE_CHAT_SESSION_ID, "alpha"].map((sessionId) => ({
      sessionId,
    }));
    using fixture = renderAppShellNavigation(
      {},
      {
        snapshot: {
          state: {},
          children: {
            appShellStore: { state: { navigationVersion: 4, recentVisits }, children: {} },
          },
        },
      },
    );
    act(() => {
      fixture.root.settingsStore.appearance.leftToolbar.preferences = {
        autoHide: false,
        layout: "slim",
        recentCount: 2,
      };
    });
    const rail = screen.getByRole("navigation", { name: "Projects and global utilities" });
    const recents = within(rail).getByRole("region", { name: "Recents" });
    expect(
      within(recents)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open beta conversation in beta", "Open alpha conversation in alpha"]);
    expect(within(rail).getAllByRole("button")[0]).toBe(cakeChatButton());
  });

  it("moves only a visited Project Chat, restores its ordered row on eviction and hides Recents at zero", async () => {
    using fixture = renderAppShellNavigation({}, { history: ["beta"] });
    registerLocalChats(fixture);
    const rail = within(screen.getByRole("navigation", { name: "Projects and global utilities" }));
    const regular = within(rail.getByRole("region", { name: "Projects" }));
    const names = () =>
      regular.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    const initial = names();
    const project = "Open Project Chat for beta";
    expect(initial).toContain(project);
    await fixture.user.click(regular.getByRole("button", { name: project }));
    expect(names()).toEqual(initial.filter((label) => label !== project));
    expect(rail.getAllByRole("button", { name: project })).toHaveLength(1);
    const limit = (recentCount: number) =>
      act(() => {
        fixture.root.settingsStore.appearance.leftToolbar.preferences = {
          autoHide: false,
          layout: "dynamic",
          recentCount,
        };
      });
    limit(1);
    const chat = cakeChatButton();
    const recentProject = rail.getByRole("button", { name: project });
    expect(recentProject.getAttribute("aria-current")).toBe("page");
    expect(chat.getAttribute("aria-current")).toBeNull();
    await fixture.user.click(chat);
    await expectCakeChat();
    expect(rail.getAllByRole("button")[0]).toBe(chat);
    expect(rail.getByRole("button", { current: "page" })).toBe(chat);
    expect(within(rail.getByRole("region", { name: "Recents" })).getByRole("button")).toBe(
      recentProject,
    );
    await selectProjectSession(fixture, "alpha");
    expect(chat.getAttribute("aria-current")).toBeNull();
    expect(names()).toEqual(initial);
    limit(0);
    expect(rail.queryByRole("region", { name: "Recents" })).toBeNull();
    expect(cakeChatButton()).toBe(chat);
  });

  const removalMenus = () => ({
    showSessionContextMenu: vi.fn<Client["electron"]["showSessionContextMenu"]>(async (input) =>
      input.recent ? { action: "remove-from-recents" } : undefined,
    ),
    showProjectContextMenu: vi.fn<Client["electron"]["showProjectContextMenu"]>(async (input) =>
      input.recent ? "remove-from-recents" : undefined,
    ),
  });
  const rightClick = (user: ReturnType<typeof renderAppShellNavigation>["user"], target: Element) =>
    user.pointer({ keys: "[MouseRight]", target });

  it("removes only the visit of a recent session, across background activity and reload", async () => {
    const electron = removalMenus();
    const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () => undefined);
    let snapshot: StoreSnapshot;
    {
      using fixture = renderAppShellNavigation({ electron, projectSessions: { resolve } });
      const { root, models, user } = fixture;
      const ids = () => root.projectRailStore.recents.map((row) => row.sessionId);
      await selectProjectSession(fixture, "alpha");
      await selectProjectSession(fixture, "beta");
      const before = toSnapshot(models.sessionCatalog);
      await rightClick(
        user,
        screen.getByRole("button", { name: "Open alpha conversation in alpha" }),
      );
      await waitFor(() => expect(ids()).toEqual(["beta"]));
      expect(electron.showSessionContextMenu.mock.calls[0]![0]).toMatchObject({
        sessionId: "alpha",
        recent: true,
      });
      expect(toSnapshot(models.sessionCatalog)).toEqual(before);
      expect(resolve).not.toHaveBeenCalled();
      expect(root.appShellStore.activeConversation?.sessionId).toBe("beta");
      act(() => {
        const alpha = models.sessionCatalog.find("alpha")!;
        alpha.running = true;
        alpha.unread = true;
        alpha.title = "Finished in the background";
      });
      expect(ids()).toEqual(["beta"]);
      snapshot = toSnapshot(root)!;
    }
    using restored = renderAppShellNavigation({}, { snapshot });
    const ids = () => restored.root.projectRailStore.recents.map((row) => row.sessionId);
    expect(ids()).toEqual(["beta"]);
    await selectProjectSession(restored, "alpha");
    expect(ids()).toEqual(["alpha", "beta"]);
  });

  it("keeps a removed open session out of Recents until it is left and reopened", async () => {
    using fixture = renderAppShellNavigation({ electron: removalMenus() });
    const { root, user } = fixture;
    const ids = () => root.projectRailStore.recents.map((row) => row.sessionId);
    await selectProjectSession(fixture, "beta");
    await selectProjectSession(fixture, "alpha");
    await rightClick(
      user,
      screen.getByRole("button", { name: "Open alpha conversation in alpha" }),
    );
    await waitFor(() => expect(ids()).toEqual(["beta"]));
    const expectOpen = () =>
      expect(root.appShellStore.activeConversation).toEqual({
        kind: "project-session",
        sessionId: "alpha",
      });
    const interact = () => user.click(screen.getByRole("combobox", { name: "Message" }));
    expectOpen();
    await interact();
    expect(root.appShellStore.lastInteractedConversation?.sessionId).toBe("alpha");
    expect(ids()).toEqual(["beta"]);
    // Selecting it where it already is, or uncovering it from Settings, is not a reopen.
    await selectProjectSession(fixture, "alpha");
    expect(ids()).toEqual(["beta"]);
    await user.click(settings());
    await user.click(screen.getByRole("button", { name: "Back to chat" }));
    await interact();
    expectOpen();
    expect(ids()).toEqual(["beta"]);
    // Removing another entry does not release the open one.
    await rightClick(user, screen.getByRole("button", { name: "Open beta conversation in beta" }));
    await waitFor(() => expect(ids()).toEqual([]));
    await interact();
    expect(ids()).toEqual([]);

    await selectProjectSession(fixture, "beta");
    expect(ids()).toEqual(["beta"]);
    await selectProjectSession(fixture, "alpha");
    expect(ids()).toEqual(["alpha", "beta"]);
  });

  it("returns a removed recent project to its place in Projects, across background activity and reload", async () => {
    const electron = removalMenus();
    const name = "Open Project Chat for beta";
    const projects = () => within(screen.getByRole("region", { name: "Projects" }));
    const labels = () =>
      projects()
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"));
    let snapshot: StoreSnapshot;
    let chatId: string;
    {
      using fixture = renderAppShellNavigation({ electron });
      const { root, models, user } = fixture;
      chatId = registerLocalChats(fixture);
      const initial = labels();
      // A project outside Recents keeps its ordinary menu.
      await rightClick(user, projects().getByRole("button", { name }));
      await waitFor(() => expect(electron.showProjectContextMenu).toHaveBeenCalledTimes(1));
      expect(electron.showProjectContextMenu.mock.calls[0]![0].recent).toBeUndefined();
      await user.click(projects().getByRole("button", { name }));
      await waitFor(() => expect(root.appShellStore.activeConversation?.sessionId).toBe(chatId));
      expect(labels()).not.toContain(name);

      await rightClick(user, screen.getByRole("button", { name }));
      await waitFor(() => expect(labels()).toEqual(initial));
      expect(electron.showProjectContextMenu.mock.calls[1]![0]).toMatchObject({
        path: "/beta",
        recent: true,
      });
      expect(screen.queryByRole("region", { name: "Recents" })).toBeNull();
      expect(root.projectCatalogStore.find("/beta")).toBeDefined();
      // The open Project Chat stays open and selected, in the ordinary list.
      expect(root.appShellStore.activeConversation?.sessionId).toBe(chatId);
      expect(projects().getByRole("button", { name }).getAttribute("aria-current")).toBe("page");
      await user.click(projects().getByRole("button", { name }));
      act(() => {
        models.sessionCatalog.find("beta")!.running = true;
        models.cakeChatCatalog.find(chatId)!.unread = true;
      });
      expect(labels()).toEqual(initial);
      snapshot = toSnapshot(root)!;
    }
    using restored = renderAppShellNavigation({}, { snapshot });
    registerLocalChats(restored);
    expect(labels()).toContain(name);
    await restored.user.click(projects().getByRole("button", { name }));
    await waitFor(() => expect(labels()).not.toContain(name));
  });

  it("makes a removed open project recent when it is reopened from the artifact library", async () => {
    using fixture = renderAppShellNavigation({ electron: removalMenus() });
    const { root, user } = fixture;
    const chatId = registerLocalChats(fixture);
    const project = () => screen.getByRole("button", { name: "Open Project Chat for beta" });
    const ids = () => root.projectRailStore.recents.map((row) => row.sessionId);
    await user.click(project());
    await waitFor(() => expect(ids()).toEqual([chatId]));
    await rightClick(user, project());
    await waitFor(() => expect(ids()).toEqual([]));
    await openLibrary(user);
    expect(ids()).toEqual([]);
    await user.click(project());
    await waitFor(() => expect(ids()).toEqual([chatId]));
  });

  it("keeps Global Cake Chat as the sidebar library link target and honors an explicit caller", async () => {
    using fixture = renderAppShellNavigation();
    await fixture.user.click(cakeChatButton());
    await openLibrary(fixture.user);
    expect(fixture.root.artifactLibraryStore.activeSessionId).toBe(CAKE_CHAT_SESSION_ID);
    act(() => fixture.root.navigationStore.showArtifactLibrary("alpha"));
    expect(fixture.root.artifactLibraryStore.activeSessionId).toBe("alpha");
  });

  it.each(
    (["project-session", "project-chat"] as const).flatMap((initial) =>
      (["settings", "automations", "artifact-library"] as const).map((destination) => ({
        initial,
        destination,
      })),
    ),
  )(
    "leaves $initial for exclusive $destination and reselects only the requested project",
    async ({ initial, destination }) => {
      using fixture = renderAppShellNavigation();
      const global = toSnapshot(fixture.models.cakeChatCatalog).sessions![0]!;
      const projectChats = ["alpha", "beta"].map((name, index) => ({
        ...global,
        sessionId: `project-chat:${(index === 0 ? "a" : "b").repeat(64)}`,
        title: name,
        projectPath: `/${name}`,
      }));
      act(() =>
        applySnapshot(fixture.models.cakeChatCatalog, {
          loaded: true,
          sessions: [global, ...projectChats],
        }),
      );
      for (const chat of projectChats) {
        act(() => fixture.root.cakeChatCollectionStore.registry.load(chat.sessionId));
        await fixture.publishCakeChatProjection(chat.sessionId, [], "Snapshot");
      }
      const projectButton = (name: string) =>
        screen.getByRole("button", { name: `Open Project Chat for ${name}` });
      const expectProject = (name: string) => {
        expect(fixture.root.workspaceProjectPath).toBe(`/${name}`);
        const sessionActive = initial === "project-session" && name === "alpha";
        const selected = sessionActive
          ? screen.getByRole("button", { name: "Open alpha conversation in alpha" })
          : projectButton(name);
        expect(selected.getAttribute("aria-current")).toBe("page");
        if (sessionActive) expect(projectButton(name).getAttribute("aria-current")).toBeNull();
        expect(
          document.querySelectorAll('[data-slot="project-rail"] [aria-current="page"]'),
        ).toHaveLength(1);
      };
      if (initial === "project-session") await selectProjectSession(fixture, "alpha");
      else await fixture.user.click(projectButton("alpha"));
      expectProject("alpha");
      if (destination === "artifact-library") await openLibrary(fixture.user);
      else
        await fixture.user.click(
          screen.getByRole("button", {
            name: destination === "settings" ? "Settings" : "Automations",
          }),
        );

      expect(fixture.root.appShellStore.workspace).toBe(destination);
      expect(fixture.root.appShellStore.selection).toEqual({ kind: destination });
      expect(fixture.root.appShellStore.activeConversation).toBeUndefined();
      expect(fixture.root.workspaceProjectPath).toBeUndefined();
      expect(fixture.root.workspaceSession).toBeUndefined();
      expect(fixture.root.terminalStore.activeTarget).toBeUndefined();
      expect(
        document.querySelector('[data-slot="workspace"]')?.getAttribute("data-session-id"),
      ).toBeNull();
      expect(document.querySelector('[data-slot="session-pane"]')).toBeNull();
      expect(screen.queryByRole("complementary", { name: "Workspace" })).toBeNull();
      expect(screen.queryByRole("navigation", { name: "Conversation breadcrumb" })).toBeNull();
      expect(
        document.querySelector('[aria-label^="Open Project Chat for"][aria-current="page"]'),
      ).toBeNull();
      if (destination === "artifact-library") {
        expect(fixture.root.artifactLibraryStore.activeSessionId).toBe(
          initial === "project-chat" ? projectChats[0]!.sessionId : "alpha",
        );
        expect(screen.getByRole("textbox", { name: "Search artifact library" })).toBeDefined();
        expect(screen.getByRole("button", { name: "Artifacts" }).getAttribute("aria-current")).toBe(
          "page",
        );
        // Unlike full-window application views, the library keeps the rail reachable.
        await fixture.user.click(projectButton("beta"));
      } else {
        expect(
          screen.getByRole("heading", {
            name: destination === "settings" ? "Settings" : "Automations",
          }),
        ).toBeDefined();
        await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
        expectProject("alpha");
        await fixture.user.click(projectButton("beta"));
      }
      await waitFor(() => expectProject("beta"));
      expect(projectButton("alpha").getAttribute("aria-current")).toBeNull();
      expect(fixture.root.appShellStore.applicationSurface).toBeUndefined();
      expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe(
        projectChats[1]!.sessionId,
      );
      await fixture.user.click(cakeChatButton());
      await expectCakeChat();
      expect(fixture.root.workspaceProjectPath).toBeUndefined();
      expect(cakeChatButton().getAttribute("aria-current")).toBe("page");
      expect(projectButton("beta").getAttribute("aria-current")).toBeNull();
    },
  );

  it("switches non-project routes without reactivating a retained project, then returns to it", async () => {
    using fixture = renderAppShellNavigation();
    await selectProjectSession(fixture, "alpha");
    // These public routing intents also serve callers outside the (hidden) project rail.
    for (const destination of [
      "settings",
      "automations",
      "artifact-library",
      "automations",
      "settings",
    ] as const) {
      act(() => {
        if (destination === "settings") fixture.root.navigationStore.showSettings();
        else if (destination === "automations") fixture.root.navigationStore.showAutomations();
        else fixture.root.navigationStore.showArtifactLibrary();
      });
      expect(fixture.root.appShellStore.selection).toEqual({ kind: destination });
      expect(fixture.root.appShellStore.activeConversation).toBeUndefined();
      expect(fixture.root.workspaceProjectPath).toBeUndefined();
      expect(fixture.root.workspaceSession).toBeUndefined();
      expect(document.querySelector('[data-slot="session-pane"]')).toBeNull();
    }
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: "alpha",
    });
    expect(fixture.root.workspaceProjectPath).toBe("/alpha");
    expect(screen.getByRole("combobox", { name: "Message" })).toBeDefined();
  });

  it.each(
    (["project", "cake-chat"] as const).flatMap((workspace) =>
      (["settings", "artifact-library"] as const).map((cover) => ({ workspace, cover })),
    ),
  )(
    "starts global after $workspace under $cover, retaining explicit visit history",
    async ({ workspace, cover }) => {
      let saved: StoreSnapshot;
      {
        using fixture = renderAppShellNavigation();
        await fixture.selectSession("alpha");
        await expectProjectChat("alpha");
        await fixture.selectSession("beta");
        await expectProjectChat("beta");
        if (workspace === "cake-chat") {
          await fixture.user.click(cakeChatButton());
          await expectCakeChat();
        }
        if (cover === "settings") await fixture.user.click(settings());
        else await openLibrary(fixture.user);
        saved = toSnapshot(fixture.root) ?? {};
      }
      using restored = renderAppShellNavigation({}, { snapshot: saved });
      await expectCakeChat();
      expect(screen.queryByText("Model configuration")).toBeNull();
      expect(screen.queryByText("No artifacts match this view.")).toBeNull();
      // Window visits survive covering/restoration without becoming pane-local history.
      await openLibrary(restored.user);
      await restored.pressHistory("back");
      await expectProjectChat(workspace === "cake-chat" ? "beta" : "alpha");
      await openLibrary(restored.user);
      await restored.pressHistory("forward");
      if (workspace === "cake-chat") await expectCakeChat();
      else await expectProjectChat("beta");
    },
  );

  it.each([false, true])(
    "resolving the selected Project Session opens its local Project Chat, not global or history (prior visit: %s)",
    async (priorVisit) => {
      const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () => undefined);
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
        TurnId.make("10000000-0000-4000-8000-000000000001"),
      );
      using fixture = renderAppShellNavigation(
        { projectSessions: { resolve }, sessionChats: { prompt } },
        { transcriptViewport: true },
      );
      const localId = `project-chat:${"b".repeat(64)}`;
      act(() =>
        applySnapshot(fixture.models.cakeChatCatalog, {
          loaded: true,
          sessions: [
            ...(toSnapshot(fixture.models.cakeChatCatalog).sessions ?? []),
            {
              ...toSnapshot(fixture.models.cakeChatCatalog).sessions?.[0],
              sessionId: localId,
              title: "beta",
              projectPath: "/beta",
            },
          ],
        }),
      );
      const local = fixture.root.cakeChatCollectionStore.registry.load(localId);
      const global = fixture.root.cakeChatCollectionStore.registry.find(CAKE_CHAT_SESSION_ID)!;
      act(() => {
        global.conversationSessionStore.composerStore.draftStore.setText("Global draft");
        local.conversationSessionStore.composerStore.draftStore.setText("Project draft");
      });
      await fixture.publishCakeChatProjection(
        localId,
        [
          {
            id: "local-history",
            kind: "text",
            role: "assistant",
            text: "Local project history",
            status: "complete",
          },
        ],
        "Snapshot",
      );
      if (priorVisit) {
        await selectProjectSession(fixture, "alpha");
        await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Alpha draft");
      }
      await selectProjectSession(fixture, "beta");
      await fixture.showSessions();
      await fixture.user.click(screen.getByRole("button", { name: "Resolve beta conversation" }));
      await waitFor(() =>
        expect(fixture.root.appShellStore.activeConversation).toEqual({
          kind: "cake-chat",
          sessionId: localId,
        }),
      );
      expect(resolve).toHaveBeenCalledWith(
        { sessionId: "beta", workingDirectory: "/beta", userInitiated: true },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(
        within(screen.getByRole("navigation", { name: "Project identity" }))
          .getByRole("button", { name: "beta" })
          .getAttribute("aria-current"),
      ).toBe("page");
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe(localId);
      expect(cakeChatButton().getAttribute("aria-current")).not.toBe("page");
      expect(screen.queryByTestId("resolved-session-notice")).toBeNull();
      expect(await screen.findByText("Local project history", inMessage)).toBeDefined();
      const composer = screen.getByRole("combobox", { name: "Message Project Chat" });
      expect(composer).toHaveProperty("value", "Project draft");
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
      expect(prompt).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: localId, text: "Project draft" }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(global.conversationSessionStore.composerStore.draftStore.text).toBe("Global draft");
      if (priorVisit) {
        await fixture.pressHistory("back");
        await expectProjectChat("alpha");
        await fixture.pressHistory("forward");
        expect(await screen.findByRole("combobox", { name: "Message Project Chat" })).toBeDefined();
        expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe(localId);
        expect(screen.queryByRole("combobox", { name: "Message Cake Chat" })).toBeNull();
      }
      await fixture.publishResolved("beta");
      await selectProjectSession(fixture, "beta");
      expect(fixture.root.appShellStore.activeConversation).toEqual({
        kind: "project-session",
        sessionId: "beta",
      });
      expect(
        screen.getByRole("navigation", { name: "Conversation identity" }).textContent,
      ).toContain("beta conversation");
      expect(screen.getByTestId("resolved-session-notice")).toBeDefined();
      expect(screen.getByRole("combobox", { name: "Message" })).toBeDefined();
      expect(resolve).toHaveBeenCalledOnce();
      if (priorVisit) {
        await selectProjectSession(fixture, "alpha");
        expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty(
          "value",
          "Alpha draft",
        );
      }
    },
  );

  it.each(["alpha", "cake-chat"])(
    "resolving a background session retains the current %s view and draft",
    async (view) => {
      const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () => undefined);
      using fixture = renderAppShellNavigation({ projectSessions: { resolve } });
      await selectProjectSession(fixture, "beta");
      await selectProjectSession(fixture, "alpha");
      if (view === "cake-chat") await fixture.user.click(cakeChatButton());
      const composerName = view === "cake-chat" ? "Message Cake Chat" : "Message";
      await fixture.user.type(
        screen.getByRole("combobox", { name: composerName }),
        "Keep this draft",
      );
      const selected = fixture.root.appShellStore.activeConversation;
      await act(async () => fixture.root.sidebarStore.setSessionResolved("beta", true));
      await fixture.publishResolved("beta");
      expect(resolve).toHaveBeenCalledOnce();
      expect(fixture.root.appShellStore.activeConversation).toEqual(selected);
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe(selected?.sessionId);
      expect(screen.getByRole("combobox", { name: composerName })).toHaveProperty(
        "value",
        "Keep this draft",
      );
    },
  );

  it("keeps the viewed session and draft when manual resolution fails", async () => {
    const pending = Promise.withResolvers<void>();
    const resolve = vi.fn<Client["projectSessions"]["resolve"]>(() => pending.promise);
    using fixture = renderAppShellNavigation({ projectSessions: { resolve } });
    await selectProjectSession(fixture, "beta");
    await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Keep my draft");
    await fixture.showSessions();
    const recent = () => screen.queryByRole("button", { name: "Open beta conversation in beta" });
    expect(recent()).not.toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Resolve beta conversation" }));
    expect(recent()).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve beta conversation" })).toBeNull();
    await act(async () => pending.reject(new Error("Session is still running")));
    expect(await screen.findByText("Session is still running")).toBeDefined();
    expect(recent()).not.toBeNull();
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: "beta",
    });
    expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty(
      "value",
      "Keep my draft",
    );
  });

  it.each(["agent", "automatic"] as const)(
    "%s live resolution returns to the owning local chat and removes retired selection",
    async (origin) => {
      const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () => undefined);
      using fixture = renderAppShellNavigation({ projectSessions: { resolve } });
      await selectProjectSession(fixture, "beta");
      await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Keep my draft");
      const localId = registerLocalChats(fixture);
      const session = fixture.root.sessionRegistry.findSession("beta");
      if (origin === "agent") {
        await act(async () => {
          expect(
            await fixture.root.sessionRetirementStore.setProjectSessionsResolved(
              ["beta"],
              true,
              "agent",
            ),
          ).toBe(1);
        });
        expect(resolve).toHaveBeenCalledWith(
          { sessionId: "beta", workingDirectory: "/beta", userInitiated: false },
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
      }
      await fixture.publishResolved("beta");
      await waitFor(() =>
        expect(fixture.root.appShellStore.activeConversation).toEqual({
          kind: "cake-chat",
          sessionId: localId,
        }),
      );
      expect(screen.getByRole("combobox", { name: "Message Project Chat" })).toBeDefined();
      expect(screen.queryByTestId("resolved-session-notice")).toBeNull();
      expect(screen.queryByRole("navigation", { name: "Conversation identity" })).toBeNull();
      expect(fixture.root.sessionLayoutStore.history).not.toContain("beta");
      // Retained observers can finish landing receipts; their composer is no longer displayed.
      expect(fixture.root.sessionRegistry.findSession("beta")).toBe(session);
      expect(session?.conversationSessionStore.composerStore.draftStore.text).toBe("Keep my draft");
    },
  );

  it.each(["Resolved", "Snapshot"] as const)(
    "routes a selected session's %s signal without list details using its owning project",
    async (update) => {
      using fixture = renderAppShellNavigation({}, { transcriptViewport: true });
      const localId = registerLocalChats(fixture);
      await selectProjectSession(fixture, "beta");
      await fixture.publishCakeChatProjection(
        localId,
        [
          {
            id: "local-history",
            kind: "text",
            role: "assistant",
            text: "Owning project transcript",
            status: "complete",
          },
        ],
        "Snapshot",
      );
      act(() => {
        applySessionSignalsUpdate(fixture.models.sessionCatalog, {
          _tag: "Snapshot",
          sessions: [
            {
              sessionId: "beta",
              projectPath: "/beta",
              workingDirectory: "/worktrees/beta",
              running: false,
              unread: false,
            },
          ],
        });
        // The currently selected project is not routing authority for the visible session.
        fixture.root.projectWorkbenchStore.projectOpenStore.activate("/alpha");
        // Hidden Sessions releases details. The background stream still knows ownership.
        applySnapshot(fixture.models.sessionCatalog, { sessions: [] });
      });
      expect(fixture.root.conversationNavigatorStore.projectPathForSession("beta")).toBe("/beta");
      await act(async () => {
        applySessionSignalsUpdate(
          fixture.models.sessionCatalog,
          update === "Resolved"
            ? { _tag: "Resolved", sessionId: "beta" }
            : { _tag: "Snapshot", sessions: [], resolvedSessionIds: ["beta"] },
        );
      });
      await waitFor(() =>
        expect(fixture.root.appShellStore.activeConversation).toEqual({
          kind: "cake-chat",
          sessionId: localId,
        }),
      );
      expect(await screen.findByText("Owning project transcript", inMessage)).toBeDefined();
      expect(screen.getByRole("combobox", { name: "Message Project Chat" })).toBeDefined();
      expect(screen.getByRole("navigation", { name: "Project identity" }).textContent).toBe("beta");
      expect(screen.queryByRole("navigation", { name: "Conversation identity" })).toBeNull();
      expect(fixture.root.sessionLayoutStore.history).not.toContain("beta");
    },
  );

  it("ignores an unrelated background resolution signal without changing selection or draft", async () => {
    using fixture = renderAppShellNavigation();
    registerLocalChats(fixture);
    await selectProjectSession(fixture, "alpha");
    await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Current draft");
    await act(async () =>
      applySessionSignalsUpdate(fixture.models.sessionCatalog, {
        _tag: "Resolved",
        sessionId: "beta",
      }),
    );
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: "alpha",
    });
    expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty(
      "value",
      "Current draft",
    );
  });

  it("does not redirect on first learning that an unknown selection was already archived", async () => {
    using fixture = renderAppShellNavigation();
    registerLocalChats(fixture);
    await selectProjectSession(fixture, "beta");
    act(() => applySnapshot(fixture.models.sessionCatalog, { sessions: [] }));
    await fixture.publishResolved("beta");
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: "beta",
    });
    expect(screen.getByTestId("resolved-session-notice")).toBeDefined();
  });

  it("does not redirect a session opened while its background resolution was pending", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    using fixture = renderAppShellNavigation({ projectSessions: { resolve: () => pending } });
    await selectProjectSession(fixture, "alpha");
    let resolving!: Promise<boolean>;
    act(() => {
      resolving = fixture.root.sessionRetirementStore.setProjectSessionResolved("beta", true);
    });
    // Active search omits pending rows, but a direct session link still works.
    await act(async () => {
      await fixture.root.navigationStore.openSession("beta");
    });
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("beta");
    await act(async () => {
      finish();
      await resolving;
    });
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: "beta",
    });
    expect(screen.getByRole("combobox", { name: "Message" })).toBeDefined();
  });

  it("does not redirect navigation made while selected-session resolution is pending", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    using fixture = renderAppShellNavigation({ projectSessions: { resolve: () => pending } });
    await selectProjectSession(fixture, "beta");
    let resolving!: Promise<boolean>;
    act(() => {
      resolving = fixture.root.sessionRetirementStore.setProjectSessionResolved("beta", true);
    });
    await selectProjectSession(fixture, "alpha");
    await act(async () => {
      finish();
      await resolving;
    });
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: "alpha",
    });
    await expectProjectChat("alpha");
  });

  it("traverses project and Cake Chat visits without recording reselections and truncates a divergent forward branch", async () => {
    const open = vi.fn<Client["projectSessions"]["open"]>(async () => undefined);
    using fixture = renderAppShellNavigation({ projectSessions: { open } });
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    await fixture.user.click(cakeChatButton());
    await expectCakeChat();
    await fixture.user.click(cakeChatButton());
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectProjectChat("alpha");
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    expect(fixture.root.appShellStore.canGoForward).toBe(true);
    await openLibrary(fixture.user);
    await fixture.pressHistory("forward");
    await expectCakeChat();
    expect(fixture.root.appShellStore.canGoForward).toBe(false);

    await fixture.selectSession("beta");
    await expectProjectChat("beta");
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectCakeChat();
    await fixture.selectSession("gamma");
    await expectProjectChat("gamma");
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectCakeChat();
    await openLibrary(fixture.user);
    await fixture.pressHistory("forward");
    await expectProjectChat("gamma");

    // Selecting an earlier visited session directly is a new visit, not a traversal.
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectProjectChat("gamma");
    expect(open).toHaveBeenCalledWith(
      { sessionId: "gamma", workingDirectory: "/gamma" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("skips newly resolved project visits in both directions but retains the permanent Cake Chat", async () => {
    using fixture = renderAppShellNavigation();
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    await fixture.selectSession("beta");
    await expectProjectChat("beta");
    await fixture.user.click(cakeChatButton());
    await fixture.selectSession("gamma");
    await expectProjectChat("gamma");
    await fixture.publishResolved("beta");
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectCakeChat();
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectProjectChat("alpha");
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    await openLibrary(fixture.user);
    await fixture.pressHistory("forward");
    await expectCakeChat();
    await openLibrary(fixture.user);
    await fixture.pressHistory("forward");
    await expectProjectChat("gamma");
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
  });

  it("keeps an archived preview out of history until restoration is published", async () => {
    const restore = vi.fn<Client["projectSessions"]["restore"]>(async () => undefined);
    using fixture = renderAppShellNavigation(
      { projectSessions: { restore } },
      { resolvedIds: ["beta"] },
    );
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    await fixture.selectSession("beta");
    await expectProjectChat("beta");
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
    await fixture.showSessions("/beta");
    await fixture.user.click(screen.getByRole("button", { name: "Restore beta conversation" }));
    expect(restore).toHaveBeenCalledWith(
      { sessionId: "beta", workingDirectory: "/beta", userInitiated: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    // Successful RPC alone must not promote an archived preview.
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    await fixture.publishResolved("beta", false);
    await openLibrary(fixture.user);
    await fixture.pressHistory("back");
    await expectProjectChat("alpha");
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    await openLibrary(fixture.user);
    await fixture.pressHistory("forward");
    await expectProjectChat("beta");
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
  });

  it("deletes an archived preview and returns to the retained visit without recording the preview", async () => {
    const deleteSession = vi.fn<Client["workspaces"]["deleteSession"]>(async (sessionId) => {
      await fixture.publishRemoved(sessionId);
      return defaultApplicationState();
    });
    using fixture = renderAppShellNavigation(
      {
        electron: { showSessionContextMenu: async () => ({ action: "delete" }) },
        workspaces: { deleteSession },
      },
      { resolvedIds: ["beta"] },
    );
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    await fixture.selectSession("beta");
    await expectProjectChat("beta");
    await fixture.showSessions("/beta");
    await fixture.user.pointer({ target: sessionButton("beta"), keys: "[MouseRight]" });
    await waitFor(() =>
      expect(deleteSession).toHaveBeenCalledWith(
        "beta",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    await expectProjectChat("alpha");
    expect(fixture.root.appShellStore.canGoBack).toBe(false);
    expect(fixture.root.appShellStore.canGoForward).toBe(false);
  });

  it.each([false, true])(
    "a pending cached selection respects a newer Settings intent (open Settings: %s)",
    async (showSettings) => {
      using fixture = renderAppShellNavigation({}, { history: ["beta"] });
      const frames = new Map<number, FrameRequestCallback>();
      let frameId = 0;
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        frames.set(++frameId, callback);
        return frameId;
      });
      vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
      // Deliberately leave selection pending; the normal fixture helper waits for it to land.
      await fixture.user.click(screen.getByRole("button", { name: "Search sessions" }));
      await fixture.user.click(screen.getByRole("option", { name: /^alpha conversation / }));
      expect(screen.getByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
      expect(frames.size).toBeGreaterThan(0);
      if (showSettings) {
        await fixture.user.click(settings());
        expect(screen.getByRole("button", { name: /^Agent Behavior and content$/ })).toBeDefined();
      }
      // Complete the held native-focus/selection boundary, not an elapsed sleep.
      const pending = [...frames.values()];
      frames.clear();
      await act(async () => pending.forEach((frame) => frame(0)));
      if (showSettings) {
        expect(screen.getByRole("button", { name: /^Agent Behavior and content$/ })).toBeDefined();
        await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
        await expectProjectChat("beta");
      } else await expectProjectChat("alpha");
      expect(fixture.root.projectWorkbenchStore.openingSession).toBeUndefined();
    },
  );

  it.each([false, true])(
    "commits history only when a deferred destination lands and discards a superseded traversal (diverge: %s)",
    async (diverge) => {
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const open = vi.fn<Client["projectSessions"]["open"]>((request) =>
        request.sessionId === "beta" ? pending : Promise.resolve(),
      );
      using fixture = renderAppShellNavigation(
        { projectSessions: { open } },
        { history: ["alpha", "beta", "gamma"], unhydratedIds: ["beta"] },
      );
      await openLibrary(fixture.user);
      await fixture.pressHistory("back");
      await waitFor(() =>
        expect(open).toHaveBeenCalledWith(
          { sessionId: "beta", workingDirectory: "/beta" },
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        ),
      );
      expect(fixture.root.appShellStore.canGoForward).toBe(false);
      if (diverge) {
        await fixture.selectSession("alpha");
        await expectProjectChat("alpha");
      }
      await act(async () => finish());
      await fixture.publishHydrated("beta");
      await expectProjectChat(diverge ? "alpha" : "beta");
      expect(fixture.root.appShellStore.canGoForward).toBe(!diverge);
      await openLibrary(fixture.user);
      await fixture.pressHistory(diverge ? "back" : "forward");
      await expectProjectChat("gamma");
      expect(fixture.root.appShellStore.canGoForward).toBe(diverge);
    },
  );

  it("returns from global Settings and the artifact browser to the remembered project or Cake Chat", async () => {
    const catalog = vi.fn<Client["artifacts"]["catalog"]>(async (request) => ({
      offset: request.offset ?? 0,
      limit: request.limit ?? 50,
      items: [],
      total: 0,
      hasMore: false,
    }));
    using fixture = renderAppShellNavigation({ artifacts: { catalog } });
    await fixture.selectSession("alpha");
    await expectProjectChat("alpha");
    await fixture.user.click(settings());
    expect(screen.getByRole("heading", { name: "Settings" })).toBeDefined();
    // Without a configured session model, Settings omits the Current chat section (81eb383b).
    expect(screen.queryByRole("heading", { name: "Current chat" })).toBeNull();
    expect(screen.queryByText("Model configuration")).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    await expectProjectChat("alpha");
    await openLibrary(fixture.user);
    expect(await screen.findByText("No artifacts match this view.")).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Search artifact library" })).toBeDefined();
    expect(catalog).toHaveBeenCalledWith(
      { search: "", offset: 0, limit: 50 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Close all artifacts" }));
    await expectProjectChat("alpha");
    // Reopen through the persistent rail; switching global destinations preserves
    // return memory, not current selection.
    await openLibrary(fixture.user);
    await fixture.user.click(settings());
    expect(screen.getByRole("heading", { name: "Settings" })).toBeDefined();
    // Without a configured session model, Settings omits the Current chat section (81eb383b).
    expect(screen.queryByRole("heading", { name: "Current chat" })).toBeNull();
    expect(screen.queryByText("Model configuration")).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    await expectProjectChat("alpha");

    await fixture.user.click(cakeChatButton());
    await fixture.user.click(settings());
    expect(screen.getByRole("heading", { name: "Settings" })).toBeDefined();
    // Without a configured session model, Settings omits the Current chat section (81eb383b).
    expect(screen.queryByRole("heading", { name: "Current chat" })).toBeNull();
    expect(screen.queryByText("Model configuration")).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    await expectCakeChat();
    await openLibrary(fixture.user);
    await fixture.user.click(screen.getByRole("button", { name: "Close all artifacts" }));
    await expectCakeChat();
  });
});
