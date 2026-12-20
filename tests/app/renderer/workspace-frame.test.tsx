/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot, toSnapshot } from "r-state-tree";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleListLayout } from "./settle-list-layout";
import { App } from "../../../src/renderer/components/app";
import { SidebarNavigationControls } from "../../../src/renderer/components/sidebar-navigation-controls";
import type { Client } from "../../../src/renderer/client/Client";
import { editorLease } from "./embedded-editor-workflow-fixture";
import { CakeChatWorkspaceSurface } from "../../../src/renderer/components/cake-chat-workspace-surface";
import { ProjectWorkspaceSurface } from "../../../src/renderer/components/project-workspace-surface";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { applyPartUpdate } from "../../../src/renderer/reducers/SessionPartReducer";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const projectId = "workspace-project";
const cakeChatId = `project-chat:${"a".repeat(64)}`;
type Kind = "project" | "cake-chat";
type Mode = "browser" | "vscode";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 1200, 900),
  );
  // jsdom has no SVG/text layout; Electron verifies actual geometry and input.
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
  const rect = new DOMRect(0, 0, 100, 20);
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [rect],
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(Range.prototype, "getClientRects");
});

function renderWorkspace(
  kind: Kind | "global-chat",
  mode: Mode,
  startInChat = false,
  fullApp = startInChat,
) {
  const chatId = kind === "global-chat" ? CAKE_CHAT_SESSION_ID : cakeChatId;
  const reveal = vi.fn<Client["vscode"]["reveal"]>(async () => ({
    outcome: { view: "file" },
    locations: [],
  }));
  const browserState = (sessionId: string) => ({
    sessionId,
    url: "about:blank",
    title: "Browser",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    inspecting: false,
  });
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [
      sessionSummary({ sessionId: projectId, projectPath: "/project", title: "Project task" }),
    ],
    client: {
      projectSessions: { open: async () => undefined },
      cakeChats: { open: async () => undefined },
      browser: {
        open: async (sessionId) => browserState(sessionId),
        state: async (sessionId) => browserState(sessionId),
        updateBounds: async ({ sessionId }) => browserState(sessionId),
      },
      filesystem: {
        // Link routing would choose a preview; vscode.open must bypass it.
        prepareFileLocation: async ({ location }) => ({
          viewer: "text",
          path: location.path,
          content: "Viewer content",
        }),
      },
      vscode: {
        open: async () => editorLease("a"),
        reveal,
        release: async () => undefined,
        updateBounds: async () => undefined,
        updateAnnotations: async () => undefined,
        updateSelectionHighlights: async () => undefined,
        setTheme: async () => undefined,
      },
    },
  });
  const { root, models } = fixture;
  applySnapshot(models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      {
        sessionId: chatId,
        title: "Project coordinator",
        ...(kind === "global-chat" ? {} : { projectPath: "/project" }),
      },
    ],
  });
  const session =
    kind === "project"
      ? root.sessionRegistry.load(projectId, "/project")
      : root.cakeChatCollectionStore.registry.load(chatId);
  if (kind === "project") {
    root.navigationStore.selectProjectSession(session.sessionId);
    root.projectWorkbenchStore.showLoadedSession(session.sessionId);
    root.sessionLayoutStore.ensureSession(session.sessionId);
  } else {
    root.navigationStore.selectCakeChat(session.sessionId);
    root.cakeChatCollectionStore.sessionLayoutStore.ensureSession(session.sessionId);
  }
  session.showPresentation(startInChat ? "normal" : mode);
  if (startInChat) session.toggleWorkspaceChatSidebar();
  root.workspaceNavigatorStore.setWidth(startInChat ? "normal" : mode, 440);
  applyConversationSnapshot(session.model, {
    sessionId: session.sessionId,
    sessionFile: `/sessions/${session.sessionId}`,
    parts: [
      {
        id: "answer",
        kind: "text",
        role: "assistant",
        entryId: "entry-answer",
        text: "Workspace answer",
        status: "complete",
      },
    ],
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  });
  session.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
    kind: "top",
  });
  const surface =
    kind === "project" ? (
      <ProjectWorkspaceSurface
        session={root.sessionRegistry.findSession(projectId)!}
        mode={mode}
        browserMode={false}
      />
    ) : (
      <CakeChatWorkspaceSurface
        session={root.cakeChatCollectionStore.registry.find(chatId)!}
        mode={mode}
        browserMode={false}
      />
    );
  const view = render(
    <StoreProvider store={root}>
      <>
        {fullApp ? (
          <StoreProvider store={root.fullscreenSurfaceStore}>
            <App />
          </StoreProvider>
        ) : (
          <>
            <SidebarNavigationControls />
            {surface}
          </>
        )}
      </>
    </StoreProvider>,
  );
  return {
    root,
    models,
    session,
    reveal,
    view,
    user: userEvent.setup(),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it.each(
  (["project", "cake-chat", "global-chat"] as const).flatMap((kind) =>
    (["browser", "vscode"] as const).map((mode) => ({ kind, mode })),
  ),
)(
  "$kind $mode companion only docks Project Session identity and removes the row when disabled",
  ({ kind, mode }) => {
    using f = renderWorkspace(kind, mode);
    if (kind === "project") {
      const identity = screen.getByRole("navigation", { name: "Conversation identity" });
      expect(identity.closest('[aria-label="Current conversation companion"]')).not.toBeNull();
      expect(identity.textContent).toContain("Project");
      expect(identity.textContent).toContain("Project task");
    } else {
      expect(screen.queryByRole("navigation", { name: "Conversation identity" })).toBeNull();
      expect(document.querySelector('[data-slot="conversation-identity-layout"]')).toBeNull();
    }
    act(() => f.root.settingsStore.appearance.setConversationIdentityEnabled(false));
    expect(screen.queryByRole("navigation", { name: "Conversation identity" })).toBeNull();
    expect(document.querySelector('[data-slot="conversation-identity-layout"]')).toBeNull();
    expect(screen.getByRole("navigation", { name: "Conversation breadcrumb" })).toBeDefined();
    expect(
      screen.getByRole("combobox", {
        name:
          kind === "project"
            ? "Message"
            : kind === "global-chat"
              ? "Message Cake Chat"
              : "Message Project Chat",
      }),
    ).toBeDefined();
  },
);

it.each<Mode>(["browser", "vscode"])(
  "%s companion toggles and switches transcript to-do focus like the header clear action",
  async (mode) => {
    using f = renderWorkspace("cake-chat", mode);
    const session = f.root.cakeChatCollectionStore.registry.find(cakeChatId)!;
    const items = ["A", "B"].map((title, index) => ({
      id: `00000000-0000-4000-8000-00000000001${index}`,
      title: `Task ${title}`,
      description: "",
      status: "",
      state: "open" as const,
      revision: 0,
      associations: [],
    }));
    act(() => {
      applySnapshot(f.models.projects, {
        projects: [
          {
            ...projectRecord({ path: "/project", name: "Project" }),
            todos: { ...emptyProjectTodos(), items },
          },
        ],
      });
      for (const item of items) {
        applyPartUpdate(
          session.model.parts,
          {
            id: `${item.id}-prompt`,
            kind: "text",
            role: "user",
            text: `${item.title} prompt`,
            status: "complete",
            taskTodoId: item.id,
          },
          session.sessionId,
        );
        applyPartUpdate(
          session.model.parts,
          {
            id: `${item.id}-answer`,
            kind: "text",
            role: "assistant",
            text: `${item.title} answer`,
            status: "complete",
          },
          session.sessionId,
        );
      }
    });
    const companion = within(
      screen.getByRole("complementary", {
        name: "Current conversation companion",
      }),
    );
    // The transcript heading's Focus action; the to-do pane row has its own (data-slot todo-focus).
    const focus = (title: string) =>
      companion
        .getAllByRole("button", { name: `Focus to-do: ${title}` })
        .find((button) => button.getAttribute("data-slot") !== "todo-focus")!;
    // Transcript section headings only; to-do pane rows have their own details disclosure.
    const expanded = () =>
      ["Task A", "Task B"].map((title) =>
        companion
          .queryAllByRole("button", { name: title })
          .find(
            (button) =>
              button.hasAttribute("aria-expanded") &&
              button.getAttribute("data-slot") !== "todo-disclosure",
          )
          ?.getAttribute("aria-expanded"),
      );
    await settleListLayout();
    await f.user.click(focus("Task A"));
    // The selection bar titles focus; the transcript has no task headings of its own.
    expect(expanded()).toEqual([undefined, undefined]);
    expect(companion.queryByRole("button", { name: /^Show in To-do:/ })).toBeNull();
    expect(companion.getByText("Task A prompt")).toBeDefined();
    expect(companion.queryByText("Task A answer")).toBeNull();
    expect(companion.queryByText("Task B prompt")).toBeNull();
    act(() => session.todos.toggleFocus(items[1]!));
    expect(companion.getByText("Task B prompt")).toBeDefined();
    expect(companion.queryByText("Task A prompt")).toBeNull();
    expect(session.todos.focusedItemIds).toEqual([items[1]!.id]);
    act(() => session.todos.toggleFocus(items[1]!));
    expect(expanded()).toEqual(["true", "true"]);
    expect(session.todos.focusedItems).toEqual([]);
    expect(session.todos.transcriptFocusRequest).toBeUndefined();
    expect(companion.getByText("Task A answer")).toBeDefined();
    expect(companion.getByText("Task B answer")).toBeDefined();
    await f.user.click(focus("Task A"));
    await f.user.click(companion.getByRole("button", { name: "Clear to-do focus" }));
    expect(expanded()).toEqual(["true", "true"]);
    expect(session.todos.focusedItems).toEqual([]);
    expect(f.models.projects.projects[0]!.todos.items).toEqual(items);
  },
);

it("global Cake Chat remembers Main and Browser widths using the same mode preferences", async () => {
  using f = renderWorkspace("global-chat", "browser", true);
  const mainHandle = () => screen.getByRole("separator", { name: "Resize Workspace" });
  expect(f.root.appShellStore.activeConversation?.sessionId).toBe(CAKE_CHAT_SESSION_ID);
  fireEvent.keyDown(mainHandle(), { key: "ArrowLeft" });
  await f.user.click(screen.getByRole("button", { name: "Browser" }));
  const browserHandle = () =>
    screen.getByRole("separator", { name: "Resize current session sidebar" });
  expect(browserHandle().getAttribute("aria-valuenow")).toBe("320");
  fireEvent.keyDown(browserHandle(), { key: "ArrowLeft", shiftKey: true });
  await f.user.click(screen.getByRole("button", { name: "Main" }));
  expect(mainHandle().getAttribute("aria-valuenow")).toBe("456");
  await f.user.click(screen.getByRole("button", { name: "Browser" }));
  expect(browserHandle().getAttribute("aria-valuenow")).toBe("368");
  expect(f.root.workspaceNavigatorStore.vscodeWidth).toBe(320);
});

// Real workflow Stores, Models, controls, Chat and side-chat composition.
// These assertions cover rendered wiring, not pixel layout, native input or focus.
describe.each<Kind>(["project", "cake-chat"])("%s workspace frame", (kind) => {
  it("remembers three independent widths when resizing and switching presentation modes", async () => {
    using f = renderWorkspace(kind, "browser", true);
    const navigator = f.root.workspaceNavigatorStore;
    const mainHandle = () => screen.getByRole("separator", { name: "Resize Workspace" });
    const toolHandle = () =>
      screen.getByRole("separator", { name: "Resize current session sidebar" });
    fireEvent.keyDown(mainHandle(), { key: "ArrowLeft" });
    expect(navigator.chatWidth).toBe(456);

    await f.user.click(screen.getByRole("button", { name: "Browser" }));
    expect(toolHandle().getAttribute("aria-valuenow")).toBe("320");
    fireEvent.keyDown(toolHandle(), { key: "ArrowLeft", shiftKey: true });
    expect(navigator.browserWidth).toBe(368);

    await f.user.click(screen.getByRole("button", { name: "VS Code" }));
    expect(toolHandle().getAttribute("aria-valuenow")).toBe("320");
    fireEvent.keyDown(toolHandle(), { key: "ArrowLeft" });
    expect(navigator.vscodeWidth).toBe(336);

    await f.user.click(screen.getByRole("button", { name: "Main" }));
    expect(mainHandle().getAttribute("aria-valuenow")).toBe("456");
    await f.user.click(screen.getByRole("button", { name: "Browser" }));
    expect(toolHandle().getAttribute("aria-valuenow")).toBe("368");
    await f.user.click(screen.getByRole("button", { name: "VS Code" }));
    expect(toolHandle().getAttribute("aria-valuenow")).toBe("336");
    expect([navigator.chatWidth, navigator.vscodeWidth, navigator.browserWidth]).toEqual([
      456, 336, 368,
    ]);
  });

  it.each(["normal", "vscode", "browser"] as const)(
    "%s clamps only rendered geometry and restores the preference when the window widens",
    async (mode) => {
      const observers = new Set<() => void>();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private readonly callback: () => void) {
            observers.add(callback);
          }
          observe() {}
          disconnect() {
            observers.delete(this.callback);
          }
        },
      );
      using f = renderWorkspace(
        kind,
        mode === "normal" ? "browser" : mode,
        mode === "normal",
        true,
      );
      if (mode !== "normal")
        await f.user.click(
          screen.getByRole("button", { name: mode === "browser" ? "Browser" : "VS Code" }),
        );
      const navigator = f.root.workspaceNavigatorStore;
      act(() => navigator.setWidth(mode, 900));
      const handle = () =>
        screen.getByRole("separator", {
          name: mode === "normal" ? "Resize Workspace" : "Resize current session sidebar",
        });
      // Main reserves 360px for chat; tools reserve only the 5px splitter edge.
      expect(handle().getAttribute("aria-valuenow")).toBe(mode === "normal" ? "840" : "900");
      act(() => {
        vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
          new DOMRect(0, 0, 400, 900),
        );
        observers.forEach((notify) => notify());
      });
      // Tool panes reserve the 8px gutter as well as the splitter.
      expect(handle().getAttribute("aria-valuenow")).toBe(mode === "normal" ? "40" : "387");
      expect(navigator.widthFor(mode)).toBe(900);
      using restored = createRendererStoreFixture({ snapshot: toSnapshot(f.root) });
      expect(restored.root.workspaceNavigatorStore.widthFor(mode)).toBe(900);
      act(() => {
        vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
          new DOMRect(0, 0, 1600, 900),
        );
        observers.forEach((notify) => notify());
      });
      expect(handle().getAttribute("aria-valuenow")).toBe("900");
      expect(navigator.widthFor(mode)).toBe(900);
    },
  );

  // 3d30e85c grouped header session tools: the work-log trigger stays after Terminal in every mode,
  // including VS Code, instead of moving beside the shell pane toggle.
  it("keeps one work-log trigger after Terminal in the session tools in every mode and preserves its behavior", async () => {
    using f = renderWorkspace(kind, "vscode", false, true);
    const shellControls = document.querySelector('[data-slot="shell-workspace-controls"]')!;
    const trigger = () => screen.getByRole("button", { name: "Conversation options" });
    const expectToolbarPlacement = () => {
      expect(screen.getAllByRole("button", { name: "Conversation options" })).toHaveLength(1);
      const buttons = screen.getAllByRole("button");
      expect(buttons[buttons.indexOf(trigger()) - 1]).toBe(
        screen.getByRole("button", { name: "Terminal" }),
      );
      expect(trigger().closest('[data-slot="session-tools"]')).not.toBeNull();
      expect(shellControls.contains(trigger())).toBe(false);
      expect(trigger().querySelectorAll("svg")).toHaveLength(1);
    };
    // A saved VS Code preference is not enough: the editor must actually be shown.
    expectToolbarPlacement();
    await f.user.click(screen.getByRole("button", { name: "VS Code" }));
    expectToolbarPlacement();
    const presentation = f.session.conversationSessionStore.chatStore.workLogPresentation;
    const setViewMode = vi.spyOn(presentation, "setViewMode");
    const setExpansion = vi.spyOn(presentation, "setExpansion");
    await f.user.click(trigger());
    for (const [name, value] of [
      ["Auto view mode", "auto"],
      ["Diff view mode", "diff"],
      ["Log view mode", "log"],
    ] as const) {
      await f.user.click(screen.getByRole("button", { name }));
      expect(setViewMode).toHaveBeenLastCalledWith(value);
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
    for (const [name, value] of [
      ["Collapsed work logs", "collapsed"],
      ["Compact work logs", "expanded"],
      ["Full work logs", "fully-expanded"],
    ] as const) {
      await f.user.click(screen.getByRole("button", { name }));
      expect(setExpansion).toHaveBeenLastCalledWith(value);
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
    await f.user.click(trigger());
    await f.user.click(screen.getByRole("button", { name: "Close Workspace" }));
    expectToolbarPlacement();
    await f.user.click(screen.getByRole("button", { name: "Open Workspace" }));
    expectToolbarPlacement();
    await f.user.click(screen.getByRole("button", { name: "Main" }));
    expectToolbarPlacement();
    await f.user.click(screen.getByRole("button", { name: /^Browser$/ }));
    expectToolbarPlacement();
    await f.user.click(screen.getByRole("button", { name: "VS Code" }));
    expectToolbarPlacement();
    await f.user.click(trigger());
    for (const name of ["Log view mode", "Full work logs"]) {
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
  });

  it.each(
    (["browser", "vscode"] as const).flatMap((mode) =>
      (["todos", "sessions"] as const).flatMap((tab) =>
        [false, true].map((hidden) => ({ mode, tab, hidden })),
      ),
    ),
  )(
    "navigating back to $mode selects visible Chat from $tab (hidden: $hidden)",
    async ({ mode, tab, hidden }) => {
      using f = renderWorkspace(kind, mode, false, true);
      const navigator = f.root.workspaceNavigatorStore;
      act(() => {
        navigator.show(tab);
        if (hidden) navigator.togglePane();
        f.root.sessionRegistry.load("other", "/project");
        f.root.navigationStore.showLoadedProjectSession("other");
      });
      expect(f.root.appShellStore.activeConversation?.sessionId).toBe("other");
      expect(navigator.companionTab).toBe(tab);
      expect(f.session.workspaceChatSidebarVisible).toBe(!hidden);

      await act(async () => {
        expect(await f.root.navigationStore.openSession(f.session.sessionId)).not.toBe(false);
      });
      expect(f.root.appShellStore.activeConversation?.sessionId).toBe(f.session.sessionId);
      expect(f.session.presentationMode).toBe(mode);
      expect(navigator.companionTab).toBe("chat");
      expect(navigator.paneVisible).toBe(true);
      const companion = screen.getByRole("complementary", {
        name: "Current conversation companion",
      });
      expect(within(companion).getByText("Workspace answer")).toBeDefined();
      expect(
        within(companion).getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }),
      ).toBeDefined();
      expect(
        screen.getByRole("region", {
          name: mode === "browser" ? "Browser workspace" : "VS Code workspace",
        }),
      ).toBeDefined();
      if (mode === "vscode")
        await waitFor(() =>
          expect(screen.getByTitle("VS Code workspace").getAttribute("src")).toBe(
            editorLease("a").endpoint,
          ),
        );

      // Same-session navigation and incoming projection updates must not undo manual controls.
      act(() => {
        navigator.show(tab);
        navigator.togglePane();
        applyPartUpdate(
          f.session.model.parts,
          {
            id: "streaming-answer",
            kind: "text",
            role: "assistant",
            text: "Incoming answer",
            status: "streaming",
          },
          f.session.sessionId,
        );
        applySnapshot(f.models.projects, {
          projects: [projectRecord({ path: "/project", name: "Refreshed project" })],
        });
      });
      await act(async () => {
        await f.root.navigationStore.openSession(f.session.sessionId);
      });
      expect(navigator.companionTab).toBe(tab);
      expect(navigator.paneVisible).toBe(false);
      act(() => navigator.togglePane());
      expect(navigator.companionTab).toBe(tab);
      expect(navigator.paneVisible).toBe(true);
      expect(f.session.presentationMode).toBe(mode);
    },
  );

  it.each(
    (["browser", "vscode"] as const).flatMap((mode) =>
      (["todos", "sessions"] as const).flatMap((tab) =>
        (["toolbar", "programmatic"] as const).map((entry) => ({ mode, tab, entry })),
      ),
    ),
  )("$entry entry into $mode defaults $tab to Chat only on entry", async ({ mode, tab, entry }) => {
    using f = renderWorkspace(kind, mode, true);
    const mainTab = () =>
      within(screen.getByRole("group", { name: "Workspace content" })).getByRole("button", {
        name: tab === "todos" ? /^To-dos/ : /^(?:Project|All) Sessions/,
      });
    const companionTab = (name: string | RegExp) =>
      within(screen.getByRole("group", { name: "Companion content" })).getByRole("button", {
        name,
      });
    const selectToolTab = async () => {
      await f.user.click(
        companionTab(tab === "todos" ? /^To-dos\b/ : /^(?:Project|All) Sessions\b/),
      );
    };
    const modeName = mode === "browser" ? "Browser" : "VS Code";
    const programmaticEntry = async () => {
      await act(async () => {
        if (mode === "browser") {
          f.root.projectWorkbenchStore.receive({
            type: "browser-entered",
            sessionId: f.session.sessionId,
            workspacePath: "/project",
          });
        } else {
          expect(
            await f.root.applicationControlStore.invoke(
              { name: "vscode.enter", arguments: {} },
              {
                kind: kind === "project" ? "project-session" : "cake-chat",
                sessionId: f.session.sessionId,
                projectPath: "/project",
                workingDirectory: "/project",
                title: "Invoking conversation",
              },
            ),
          ).toMatchObject({ ok: true });
        }
      });
    };

    await f.user.click(mainTab());
    expect(mainTab().getAttribute("aria-pressed")).toBe("true");
    if (entry === "toolbar") await f.user.click(screen.getByRole("button", { name: modeName }));
    else await programmaticEntry();
    expect(companionTab("Chat").getAttribute("aria-pressed")).toBe("true");

    // Manual selection or a direct To-dos action survives a refresh in the same mode.
    await selectToolTab();
    act(() =>
      applySnapshot(f.models.projects, {
        projects: [projectRecord({ path: "/project", name: "Refreshed project" })],
      }),
    );
    await programmaticEntry();
    expect(f.root.workspaceNavigatorStore.companionTab).toBe(tab);
    if (tab === "todos")
      expect(screen.getByRole("searchbox", { name: "Search to-dos" })).toBeDefined();
    else
      expect(companionTab(/^(?:Project|All) Sessions\b/).getAttribute("aria-pressed")).toBe("true");

    await f.user.click(screen.getByRole("button", { name: "Main" }));
    expect(mainTab().getAttribute("aria-pressed")).toBe("true");
    expect(f.root.workspaceNavigatorStore.companionTab).toBe(tab);
    await f.user.click(screen.getByRole("button", { name: modeName }));
    expect(companionTab("Chat").getAttribute("aria-pressed")).toBe("true");

    // Switching directly between the two tool modes is also a fresh entry.
    await selectToolTab();
    await f.user.click(
      screen.getByRole("button", {
        name: mode === "browser" ? "VS Code" : "Browser",
      }),
    );
    expect(companionTab("Chat").getAttribute("aria-pressed")).toBe("true");
  });

  it("Main navigation preserves accessory tab and visibility", async () => {
    using f = renderWorkspace(kind, "browser", false, true);
    const navigator = f.root.workspaceNavigatorStore;
    act(() => {
      f.session.showPresentation("normal");
      navigator.show("sessions");
      navigator.togglePane();
      f.session.toggleWorkspaceChatSidebar();
      f.root.sessionRegistry.load("other", "/project");
      f.root.navigationStore.showLoadedProjectSession("other");
    });
    await act(async () => {
      await f.root.navigationStore.openSession(f.session.sessionId);
    });
    expect(f.session.presentationMode).toBe("normal");
    expect(navigator.companionTab).toBe("sessions");
    expect(navigator.mode).toBe("sessions");
    expect(navigator.paneVisible).toBe(false);
    expect(f.session.workspaceChatSidebarVisible).toBe(false);
    expect(
      screen.getByRole("combobox", {
        name: kind === "project" ? "Message" : "Message Project Chat",
      }),
    ).toBeDefined();
  });

  it.each(["tool", "toolbar", "open"])(
    "shows the invoking conversation on %s VS Code entry and keeps the requested file",
    async (entry) => {
      using f = renderWorkspace(kind, "vscode", true);
      const draft = f.session.conversationSessionStore.composerStore.draftStore;
      act(() => draft.setText("Keep my draft"));
      const source = {
        kind: kind === "project" ? ("project-session" as const) : ("cake-chat" as const),
        sessionId: f.session.sessionId,
        projectPath: "/project",
        workingDirectory: "/project",
        title: "Invoking conversation",
      };
      const invoke = async (name: string, args = {}) => {
        await act(async () => {
          expect(
            await f.root.applicationControlStore.invoke({ name, arguments: args }, source),
          ).toMatchObject({ ok: true });
        });
      };
      if (entry === "tool") await invoke("vscode.enter");
      else if (entry === "open") await invoke("vscode.open", { path: "src/first.ts", line: 7 });
      else await f.user.click(screen.getByRole("button", { name: "VS Code" }));
      const companion = screen.getByRole("complementary", {
        name: "Current conversation companion",
      });
      expect(await within(companion).findByText("Workspace answer")).toBeDefined();
      expect(
        within(companion).getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }).textContent,
      ).toBe("Keep my draft");
      await invoke("vscode.open", { path: "src/services/pi/runtime/prompts/cake-chat.md" });
      expect(f.root.projectWorkbenchStore.presentationStore.filePreview).toBeUndefined();
      expect(f.reveal).toHaveBeenLastCalledWith(
        "/project",
        { kind: "working-directory", path: "src/services/pi/runtime/prompts/cake-chat.md" },
        expect.anything(),
      );
      expect(f.root.appShellStore.activeConversation?.sessionId).toBe(f.session.sessionId);
      expect(screen.getByTitle("VS Code workspace").getAttribute("src")).toBe(
        editorLease("a").endpoint,
      );
      expect(screen.getByRole("complementary", { name: "Current conversation companion" })).toBe(
        companion,
      );

      // File navigation honors a manual close; explicit entry shows the same chat again.
      await f.user.click(screen.getByRole("button", { name: "Close Workspace" }));
      await invoke("vscode.open", { path: "src/next.ts" });
      expect(
        screen.queryByRole("complementary", { name: "Current conversation companion" }),
      ).toBeNull();
      await invoke("vscode.enter");
      expect(await screen.findByText("Workspace answer")).toBeDefined();
      expect(f.reveal).toHaveBeenCalledTimes(entry === "open" ? 3 : 2);
      await waitFor(() =>
        expect(screen.getByTitle("VS Code workspace").getAttribute("src")).toBe(
          editorLease("a").endpoint,
        ),
      );
    },
  );
  it.each(
    (["browser", "vscode"] as const).flatMap((mode) =>
      (["chat", "todos", "sessions"] as const).map((tab) => ({ mode, tab })),
    ),
  )(
    "$mode shell toggle hides/restores the entire $tab pane without changing mode",
    async ({ mode, tab }) => {
      using f = renderWorkspace(kind, mode, false, true);
      await f.user.click(
        screen.getByRole("button", {
          name: mode === "browser" ? "Browser" : "VS Code",
        }),
      );
      const navigator = f.root.workspaceNavigatorStore;
      act(() => (tab === "chat" ? navigator.showChat() : navigator.show(tab)));
      const workspace = screen.getByRole("region", {
        name: mode === "browser" ? "Browser workspace" : "VS Code workspace",
      });
      const companion = () =>
        screen.queryByRole("complementary", { name: "Current conversation companion" });
      expect(companion()).not.toBeNull();
      expect(document.querySelectorAll('[data-slot="shell-workspace-toggle"]')).toHaveLength(1);
      expect(document.querySelector('[data-slot="header-chat-toggle"]')).toBeNull();
      expect(document.querySelector('[data-slot="header-sidebar-toggle"]')).toBeNull();
      const close = screen.getByRole("button", { name: "Close Workspace" });
      expect(close.getAttribute("aria-expanded")).toBe("true");
      await f.user.click(close);
      expect(companion()).toBeNull();
      expect(f.session.presentationMode).toBe(mode);
      expect(workspace.isConnected).toBe(true);
      const reopen = screen.getByRole("button", { name: "Open Workspace" });
      expect(reopen.getAttribute("aria-expanded")).toBe("false");
      await f.user.click(reopen);
      expect(companion()).not.toBeNull();
      expect(navigator.companionTab).toBe(tab);
      expect(f.session.presentationMode).toBe(mode);
      expect(workspace.isConnected).toBe(true);
    },
  );

  it.each<Mode>(["browser", "vscode"])(
    "%s collapse survives window snapshots and Main keeps its own visibility",
    async (mode) => {
      using f = renderWorkspace(kind, mode, false, true);
      await f.user.click(
        screen.getByRole("button", {
          name: mode === "browser" ? "Browser" : "VS Code",
        }),
      );
      const navigator = f.root.workspaceNavigatorStore;
      act(() => navigator.show("sessions"));
      await f.user.click(screen.getByRole("button", { name: "Close Workspace" }));
      const saved = toSnapshot(f.root);
      using restored = createRendererStoreFixture({
        snapshot: saved,
        projects: [projectRecord({ path: "/project", name: "Project" })],
        sessions: [
          sessionSummary({ sessionId: projectId, projectPath: "/project", title: "Project task" }),
        ],
      });
      // Startup is global, not the saved destination. The old conversation retains its collapse.
      const restoredSession =
        kind === "project"
          ? restored.root.sessionRegistry.load(f.session.sessionId, "/project")
          : restored.root.cakeChatCollectionStore.registry.load(f.session.sessionId);
      expect(restoredSession.workspaceChatSidebarVisible).toBe(false);
      if (kind === "project")
        restored.root.navigationStore.showLoadedProjectSession(f.session.sessionId);
      else restored.root.navigationStore.selectCakeChat(f.session.sessionId);
      restoredSession.showPresentation(mode);
      // Explicit navigation reveals Chat, then the user's close is respected again.
      if (restored.root.workspaceNavigatorStore.paneVisible)
        restored.root.workspaceNavigatorStore.togglePane();
      expect(restored.root.workspaceNavigatorStore.paneVisible).toBe(false);
      expect(restored.root.workspaceNavigatorStore.companionTab).toBe("sessions");
      restored.root.workspaceNavigatorStore.togglePane();
      expect(restored.root.workspaceNavigatorStore.paneVisible).toBe(true);
      expect(restored.root.workspaceNavigatorStore.companionTab).toBe("sessions");

      await f.user.click(screen.getByRole("button", { name: "Main" }));
      expect(
        screen.getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }),
      ).toBeDefined();
      expect(screen.getByRole("complementary", { name: "Workspace" })).toBeDefined();
      await f.user.click(screen.getByRole("button", { name: "Close Workspace" }));
      expect(screen.queryByRole("complementary", { name: "Workspace" })).toBeNull();
      expect(
        screen.getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }),
      ).toBeDefined();
      await f.user.click(screen.getByRole("button", { name: "Open Workspace" }));
      expect(screen.getByRole("complementary", { name: "Workspace" })).toBeDefined();
      expect(f.session.presentationMode).toBe("normal");
      await f.user.click(
        screen.getByRole("button", {
          name: mode === "browser" ? "VS Code" : "Browser",
        }),
      );
      // Every fresh tool-mode entry reveals Chat, including after a manual close.
      expect(navigator.paneVisible).toBe(true);
      expect(navigator.companionTab).toBe("chat");
      expect(
        screen.getByRole("complementary", { name: "Current conversation companion" }),
      ).toBeDefined();
      await f.user.click(screen.getByRole("button", { name: "Close Workspace" }));
      await f.user.click(
        screen.getByRole("button", {
          name: mode === "browser" ? "Browser" : "VS Code",
        }),
      );
      expect(navigator.paneVisible).toBe(true);
      expect(navigator.companionTab).toBe("chat");
      expect(
        screen.getByRole("complementary", { name: "Current conversation companion" }),
      ).toBeDefined();
    },
  );

  it("sizes the companion against the available center, not the desktop width", () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
      new DOMRect(64, 0, 400, 900),
    );
    using f = renderWorkspace(kind, "browser");
    expect(screen.getByRole("main").style.getPropertyValue("--workspace-chat-sidebar-width")).toBe(
      "395px",
    );
    expect(f.root.workspaceNavigatorStore.widthFor("browser")).toBe(440);
  });
  it.each<Mode>(["browser", "vscode"])(
    "%s companion retains the same conversation and draft when closed and reopened",
    async (mode) => {
      using f = renderWorkspace(kind, mode);
      const chat = f.session.conversationSessionStore.chatStore;
      const draft = f.session.conversationSessionStore.composerStore.draftStore;
      const sessionId = f.session.sessionId;
      act(() => draft.setText("Continue the same conversation"));
      await f.user.click(screen.getByRole("button", { name: "Close Workspace" }));
      expect(f.session.workspaceChatSidebarVisible).toBe(false);
      expect(f.session.sessionId).toBe(sessionId);
      expect(f.session.conversationSessionStore.chatStore).toBe(chat);
      expect(draft.text).toBe("Continue the same conversation");
      await f.user.click(screen.getByRole("button", { name: "Open Workspace" }));
      expect(f.session.workspaceChatSidebarVisible).toBe(true);
      expect(f.session.conversationSessionStore.chatStore).toBe(chat);
      expect(
        screen.getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }).textContent,
      ).toBe("Continue the same conversation");
    },
  );
  it.each<Mode>(["browser", "vscode"])(
    "%s retains the focused conversation, companion resizing, side chats and workflow slots",
    async (mode) => {
      using f = renderWorkspace(kind, mode);
      const main = screen.getByRole("main");
      const workspace = screen.getByRole("region", {
        name: mode === "browser" ? "Browser workspace" : "VS Code workspace",
      });
      expect(workspace).toBeDefined();
      expect(main.style.getPropertyValue("--workspace-chat-sidebar-width")).toBe("440px");
      expect(
        screen.getByRole("complementary", { name: "Current conversation companion" }),
      ).toBeDefined();
      expect(screen.getByRole("group", { name: "Conversation workspace" })).toBeDefined();
      expect(
        screen.getByText(kind === "project" ? "Project task" : "Project coordinator", {
          selector: "strong",
        }),
      ).toBeDefined();
      expect(
        screen.getByRole("button", {
          name: mode === "browser" ? "VS Code" : "Browser",
        }),
      ).toBeDefined();
      expect(
        screen.getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }),
      ).toBeDefined();
      expect(await screen.findByText("Workspace answer")).toBeDefined();
      if (kind === "project") {
        expect(document.querySelector('[data-slot="composer-leading-accessory"]')).toBeNull();
        act(() => f.root.sessionAssistantStore.openQuickPrompt());
        const quick = screen.getByRole("dialog", { name: "Quick session assistant" });
        await f.user.click(within(quick).getByRole("button", { name: "Open companion chat" }));
        expect(screen.getByRole("dialog", { name: "Session assistant chat" })).toBeDefined();
        await f.user.keyboard("{Escape}");
      } else {
        expect(screen.getByRole("button", { name: "Ask session assistant" })).toBeDefined();
      }
      // Uniform jsdom geometry places the message behind the composer, so its action toolbar is
      // hidden and inert; assert which actions the transcript wires, not geometry-driven placement.
      const messageActions = within(
        screen
          .getByText("Workspace answer")
          .closest("article")!
          .querySelector<HTMLElement>('[data-slot="message-action-toolbar"]')!,
      );
      for (const label of [
        "Fork response with full context into new chat",
        "Continue from response in session tree",
      ])
        expect(messageActions.queryByLabelText(label) !== null).toBe(kind === "project");

      fireEvent.keyDown(screen.getByRole("separator", { name: "Resize current session sidebar" }), {
        key: "ArrowLeft",
      });
      expect(main.style.getPropertyValue("--workspace-chat-sidebar-width")).toBe("456px");

      // The selection operation prepares the same real side-chat Store used by the transcript.
      act(() => {
        f.session.messageCommentsStore.prepareDraft({
          messageId: "answer",
          entryId: "entry-answer",
          selectedText: "Workspace",
          startOffset: 0,
          endOffset: 9,
          contextBefore: "",
          contextAfter: " answer",
        });
        f.session.conversationSessionStore.sideChatStore.open({
          key: "selection-draft",
          title: "Side chat",
          eyebrow: () => "Selection",
          chatStore: f.session.messageCommentsStore.draftChatStore,
          owned: () => true,
        });
      });
      expect(screen.getByRole("combobox", { name: "Message about selected text" })).toBeDefined();
      await f.user.click(
        within(screen.getByRole("navigation", { name: "Conversation breadcrumb" })).getByRole(
          "button",
          { name: kind === "project" ? "Project task" : "Project" },
        ),
      );
      expect(
        screen.getByRole("combobox", {
          name: kind === "project" ? "Message" : "Message Project Chat",
        }),
      ).toBeDefined();

      expect(
        screen.getByRole("region", {
          name: mode === "browser" ? "Browser workspace" : "VS Code workspace",
        }),
      ).toBe(workspace);
    },
  );
});
