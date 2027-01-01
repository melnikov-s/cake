/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  parseSessionLink,
  sessionLink,
} from "../../../src/contracts/conversations/message-reference";
import { resolveSessionLinkReference } from "../../../src/contracts/project-sessions/session-reference";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { App } from "../../../src/renderer/components/app";
import { defaultHotkeyBinding } from "../../../src/renderer/lib/hotkeys";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const projects = ["alpha", "beta", "gamma"].map((name) =>
  projectRecord({ path: `/${name}`, name }),
);
const sessions = ["alpha", "beta"].map((name) =>
  sessionSummary({ sessionId: name, title: `${name} session`, projectPath: `/${name}` }),
);
function snapshot(sessionId: string): ConversationSnapshot {
  return {
    sessionId,
    sessionFile: `/sessions/${sessionId}.jsonl`,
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
  };
}
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
function renderNavigation(
  open: Client["projectSessions"]["open"] = async () => undefined,
  navigationSessions = sessions,
  lookup?: Client["projectSessions"]["lookup"],
  projectChats = false,
  fullLink?: Client["sessionChats"]["fullLink"],
) {
  const fixture = createRendererStoreFixture({
    projects,
    sessions: navigationSessions,
    client: {
      projectSessions: { open, ...(lookup ? { lookup } : null) },
      ...(fullLink ? { sessionChats: { fullLink } } : null),
      cakeChats: { open: async () => undefined },
      electron: { chooseProject: async () => "/beta" },
      workspaces: {
        inspect: async (request) => ({ ...request }),
        registerProject: async () => defaultApplicationState(),
        loadStagedSlashCommands: async () => [],
      },
    },
  });
  if (projectChats)
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: projects.map((project, index) => ({
        sessionId: `project-chat:${String(index + 1).repeat(64)}`,
        projectPath: project.path,
        title: `${project.name} / Project Chat`,
        createdAt: project.addedAt,
        modifiedAt: project.lastOpenedAt,
        messageCount: 0,
        resolved: false,
        unread: false,
      })),
    });
  let revision = 0;
  const publish = (id: string, streaming = false, parts: ConversationSnapshot["parts"] = []) =>
    applyConversationUpdate(
      fixture.models.projectConversation(
        id,
        navigationSessions.find((session) => session.sessionId === id)!.workingDirectory,
      ),
      {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: { ...snapshot(id), streaming, parts },
      },
    );
  fixture.root.sessionRegistry.load("alpha", "/alpha");
  publish("alpha");
  fixture.root.navigationStore.selectProjectSession("alpha");
  fixture.root.projectWorkbenchStore.showLoadedSession("alpha");
  fixture.root.sessionLayoutStore.ensureSession("alpha");
  fixture.root.workspaceNavigatorStore.show("sessions");
  const user = userEvent.setup();
  const view = render(
    <StoreProvider store={fixture.root}>
      <App />
    </StoreProvider>,
  );
  return {
    root: fixture.root,
    models: fixture.models,
    user,
    async openSession(title: string) {
      await user.click(screen.getByRole("button", { name: "Search sessions" }));
      await user.type(
        within(screen.getByRole("dialog", { name: "Search sessions" })).getByRole("combobox", {
          name: "Search session titles",
        }),
        title,
      );
      await user.keyboard("{Enter}");
    },
    async hydrate(id: string, parts: ConversationSnapshot["parts"] = []) {
      await act(async () => publish(id, false, parts));
    },
    async hydrateProjectChat(index: number) {
      const sessionId = `project-chat:${String(index + 1).repeat(64)}`;
      await act(async () =>
        applyConversationUpdate(fixture.models.cakeChatConversation(sessionId), {
          _tag: "Snapshot",
          revision: ++revision,
          snapshot: { ...snapshot(sessionId), sessionFile: `/${sessionId}.sqlite` },
        }),
      );
    },
    async failHydration(id: string, message: string) {
      await act(async () => {
        const summary = navigationSessions.find((session) => session.sessionId === id)!;
        fixture.models.projectConversation(id, summary.workingDirectory).observationError = message;
      });
    },
    async publishActivity(activeIds: readonly string[]) {
      await act(async () => {
        for (const session of navigationSessions) {
          fixture.root.sessionRegistry.load(session.sessionId, session.workingDirectory);
          publish(session.sessionId, activeIds.includes(session.sessionId));
        }
      });
    },
    async publishCakeChatActivity(streaming: boolean) {
      await act(async () => {
        applySnapshot(fixture.models.cakeChatCatalog, {
          loaded: true,
          sessions: [
            sessionSummary({
              sessionId: CAKE_CHAT_SESSION_ID,
              projectPath: "/",
              title: "Cake Chat",
            }),
          ],
        });
        fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
        applyConversationUpdate(fixture.models.cakeChatConversation(CAKE_CHAT_SESSION_ID), {
          _tag: "Snapshot",
          revision: ++revision,
          snapshot: { ...snapshot(CAKE_CHAT_SESSION_ID), streaming },
        });
      });
    },
    async changeActivity() {
      await act(async () =>
        applySnapshot(fixture.models.sessionCatalog, {
          sessions: sessions.map((session) => ({
            ...session,
            modifiedAt:
              session.sessionId === "beta" ? "2026-02-01T00:00:00.000Z" : session.modifiedAt,
          })),
          resolvedHasMoreByProject: {},
        }),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(SVGElement.prototype, "getScreenCTM", {
    configurable: true,
    value: () => null,
  });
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
  Reflect.deleteProperty(SVGElement.prototype, "getScreenCTM");
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.unstubAllGlobals();
});

function pressActiveSessionShortcut(direction: "next" | "previous") {
  const binding = defaultHotkeyBinding(
    direction === "next" ? "next-active-session" : "previous-active-session",
  );
  const mac = binding.startsWith("Mod+");
  fireEvent.keyDown(window, {
    key: mac
      ? direction === "next"
        ? "}"
        : "{"
      : direction === "next"
        ? "ArrowRight"
        : "ArrowLeft",
    code: mac
      ? direction === "next"
        ? "BracketRight"
        : "BracketLeft"
      : direction === "next"
        ? "ArrowRight"
        : "ArrowLeft",
    metaKey: mac,
    altKey: !mac,
    shiftKey: true,
  });
}

function pressHistoryShortcut(direction: "back" | "forward") {
  const mac = defaultHotkeyBinding("history-back").startsWith("Mod+");
  fireEvent.keyDown(window, {
    key: mac
      ? direction === "back"
        ? "["
        : "]"
      : direction === "back"
        ? "ArrowLeft"
        : "ArrowRight",
    code: mac
      ? direction === "back"
        ? "BracketLeft"
        : "BracketRight"
      : direction === "back"
        ? "ArrowLeft"
        : "ArrowRight",
    metaKey: mac,
    altKey: !mac,
  });
}

describe("Project navigation workflow", () => {
  it("does not let an older delayed exact-ID lookup replace a newer navigation", async () => {
    const slow = sessionSummary({ sessionId: "slow", projectPath: "/beta" });
    const fast = sessionSummary({ sessionId: "fast", projectPath: "/gamma" });
    const delayed = deferred<typeof slow>();
    const lookup = vi.fn<Client["projectSessions"]["lookup"]>(({ sessionId }) =>
      sessionId === "slow" ? delayed.promise : Promise.resolve(fast),
    );
    const open = vi.fn<Client["projectSessions"]["open"]>(async () => undefined);
    using fixture = renderNavigation(open, [...sessions, slow, fast], lookup);
    await fixture.hydrate("slow");
    await fixture.hydrate("fast");
    const first = fixture.root.navigationStore.openSession("slow");
    await act(async () => {
      await fixture.root.navigationStore.openSession("fast");
    });
    await act(async () => {
      delayed.resolve(slow);
      await first;
    });
    expect(fixture.root.projectWorkbenchStore.activeSessionId).toBe("fast");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(
      { sessionId: "fast", workingDirectory: "/gamma" },
      expect.anything(),
    );
  });
  it.each(["missing", "stale"] as const)(
    "recovers a %s catalog row when opening an exact-ID worktree link, and rejects a genuinely unknown ID",
    async (state) => {
      const recovered = sessionSummary({
        sessionId: "20000000-0000-4000-8000-000000000002",
        title: "Attachment assignment",
        projectPath: "/alpha",
        projectName: "alpha",
        workingDirectory: "/alpha-worktree",
      });
      const lookup = vi.fn<Client["projectSessions"]["lookup"]>(async ({ sessionId }) => {
        if (sessionId !== recovered.sessionId) throw new Error("Unknown Project Session");
        return recovered;
      });
      const open = vi.fn<Client["projectSessions"]["open"]>(async () => undefined);
      using fixture = renderNavigation(open, [...sessions, recovered], lookup);
      await fixture.hydrate(recovered.sessionId);
      await act(async () => {
        applySnapshot(fixture.models.sessionCatalog, {
          sessions:
            state === "missing"
              ? sessions
              : [...sessions, { ...recovered, workingDirectory: "/alpha", title: "Stale title" }],
          resolvedHasMoreByProject: {},
        });
        await fixture.root.navigationStore.openSessionLink(recovered.sessionId);
      });
      expect(open).toHaveBeenCalledWith(
        { sessionId: recovered.sessionId, workingDirectory: "/alpha-worktree" },
        expect.anything(),
      );
      expect(fixture.root.projectWorkbenchStore.activeSessionId).toBe(recovered.sessionId);
      expect(fixture.root.sessionCatalogStore.find(recovered.sessionId)?.title).toBe(
        "Attachment assignment",
      );
      expect(screen.getByRole("button", { name: /^Attachment assignment / })).toBeTruthy();
      await expect(fixture.root.navigationStore.openSessionLink("unknown")).rejects.toThrow(
        "Unknown Project Session",
      );
      expect(fixture.root.sessionCatalogStore.find("unknown")).toBeUndefined();
      expect(open).toHaveBeenCalledTimes(1);
    },
  );
  it("opens the session that the backend finds for a short link, and nothing if it finds none or several", async () => {
    const left = sessionSummary({
      sessionId: "01957936-0000-7000-8000-000112345678",
      title: "Left",
      projectPath: "/beta",
    });
    const right = sessionSummary({
      sessionId: "01957936-0000-7000-8000-000212345678",
      title: "Right",
      projectPath: "/gamma",
    });
    const open = vi.fn<Client["projectSessions"]["open"]>(async () => undefined);
    const lookup = vi.fn<Client["sessionChats"]["fullLink"]>(async ({ href }) => {
      const found = resolveSessionLinkReference(parseSessionLink(href)!.sessionId, [
        left.sessionId,
        right.sessionId,
      ]);
      if (!found.ok) throw new Error(found.error);
      return sessionLink(found.sessionId);
    });
    using fixture = renderNavigation(open, [...sessions, left, right], undefined, false, lookup);
    await fixture.hydrate(left.sessionId);
    await fixture.hydrate(right.sessionId);
    for (const reference of ["12345678"])
      await expect(fixture.root.navigationStore.openSessionLink(reference)).rejects.toThrow(
        `Ambiguous session reference: ${reference}`,
      );
    await expect(fixture.root.navigationStore.openSessionLink("ffffffff")).rejects.toThrow(
      "Unknown session reference: ffffffff",
    );
    expect(open).not.toHaveBeenCalled();
    await act(async () => {
      await fixture.root.navigationStore.openSessionLink("112345678");
    });
    expect(fixture.root.projectWorkbenchStore.activeSessionId).toBe(left.sessionId);
    await act(async () => {
      await fixture.root.navigationStore.openSessionLink("212345678");
    });
    expect(fixture.root.projectWorkbenchStore.activeSessionId).toBe(right.sessionId);
    lookup.mockClear();
    await act(async () => {
      await fixture.root.navigationStore.openSessionLink(left.sessionId);
    });
    expect(fixture.root.projectWorkbenchStore.activeSessionId).toBe(left.sessionId);
    expect(lookup).not.toHaveBeenCalled();
  });
  it("cycles working sessions across projects in both directions, wraps, and skips sessions as they finish", async () => {
    const navigationSessions = [
      sessions[0]!,
      sessionSummary({ sessionId: "idle", projectPath: "/alpha", unread: true }),
      sessionSummary({
        sessionId: "second",
        projectPath: "/alpha",
        modifiedAt: "2025-01-01T00:00:00.000Z",
      }),
      sessions[1]!,
    ];
    using fixture = renderNavigation(undefined, navigationSessions);
    await fixture.publishActivity(["alpha", "second", "beta"]);
    pressActiveSessionShortcut("next");
    await waitFor(() =>
      expect(document.querySelector(".session-item.active")?.getAttribute("data-session-id")).toBe(
        "second",
      ),
    );
    pressActiveSessionShortcut("next");
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe("beta"),
    );
    pressActiveSessionShortcut("next");
    await waitFor(() =>
      expect(document.querySelector(".session-item.active")?.getAttribute("data-session-id")).toBe(
        "alpha",
      ),
    );
    pressActiveSessionShortcut("previous");
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe("beta"),
    );
    await fixture.publishActivity(["alpha", "second"]);
    pressActiveSessionShortcut("previous");
    await waitFor(() =>
      expect(document.querySelector(".session-item.active")?.getAttribute("data-session-id")).toBe(
        "second",
      ),
    );
    await fixture.publishActivity([]);
    pressActiveSessionShortcut("next");
    pressActiveSessionShortcut("previous");
    expect(document.querySelector(".session-item.active")?.getAttribute("data-session-id")).toBe(
      "second",
    );
  });

  it("cycles from an idle session and keeps its draft and focus through completions and history", async () => {
    const idle = sessionSummary({ sessionId: "idle", title: "idle session", projectPath: "/beta" });
    using fixture = renderNavigation(undefined, [...sessions, idle]);
    const composer = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
    const expectPane = (id: string) =>
      waitFor(() =>
        expect(
          document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
        ).toBe(id),
      );
    await fixture.publishActivity(["alpha", "beta"]);
    await fixture.openSession("idle session");
    await expectPane("idle");
    await fixture.user.click(composer());
    await fixture.user.keyboard("Retained idle draft");
    // A background turn finishing must not move the selection, the focus or the draft.
    await fixture.publishActivity(["alpha", "beta", "idle"]);
    await fixture.publishActivity(["alpha", "beta"]);
    await expectPane("idle");
    expect(document.activeElement).toBe(composer());
    expect(composer().value).toBe("Retained idle draft");

    pressActiveSessionShortcut("next");
    await expectPane("alpha");
    expect(composer().value).toBe("");
    pressActiveSessionShortcut("next");
    await expectPane("beta");
    await fixture.publishActivity(["alpha"]);
    pressActiveSessionShortcut("next");
    await expectPane("alpha");
    // The only working session stays selected in both directions.
    pressActiveSessionShortcut("next");
    pressActiveSessionShortcut("previous");
    await expectPane("alpha");

    await fixture.openSession("idle session");
    await expectPane("idle");
    expect(composer().value).toBe("Retained idle draft");
    pressHistoryShortcut("back");
    await expectPane("alpha");
    pressHistoryShortcut("forward");
    await expectPane("idle");
    expect(composer().value).toBe("Retained idle draft");
  });

  it("reaches a running child inside a collapsed family instead of its idle parent", async () => {
    using fixture = renderNavigation(undefined, [
      sessionSummary({ ...sessions[0]!, familyChildSessionIds: ["child"] }),
      sessionSummary({
        sessionId: "child",
        projectPath: "/alpha",
        familyParentSessionId: "alpha",
        familyDepth: 1,
        familyChildOrder: 0,
      }),
      sessions[1]!,
    ]);
    await fixture.publishActivity(["child"]);
    await fixture.user.click(screen.getByRole("button", { name: "Collapse alpha session" }));
    pressActiveSessionShortcut("next");
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe("child"),
    );
    pressActiveSessionShortcut("previous");
    expect(
      document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
    ).toBe("child");
  });

  it("includes Cake Chat in active-session cycling while it is working", async () => {
    using fixture = renderNavigation();
    await fixture.publishActivity(["alpha", "beta"]);
    await fixture.publishCakeChatActivity(true);
    pressActiveSessionShortcut("previous");
    expect(await screen.findByRole("combobox", { name: "Message Cake Chat" })).toBeDefined();
    pressActiveSessionShortcut("previous");
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe("beta"),
    );
    await fixture.publishCakeChatActivity(false);
    pressActiveSessionShortcut("next");
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
      ).toBe("alpha"),
    );
  });

  it("selects the existing session when reopening a registered project", async () => {
    const open = vi.fn<Client["projectSessions"]["open"]>(async () => undefined);
    using fixture = renderNavigation(open);
    await fixture.user.click(screen.getByRole("button", { name: "Add project" }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(
        { sessionId: "beta", workingDirectory: "/beta" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    await fixture.hydrate("beta");
    expect(await screen.findByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
    expect(screen.getAllByText("beta session").length).toBeGreaterThan(1);
  });
  it("keeps the current conversation until the requested session validates, then shows it opening, and supports returning to a cached session", async () => {
    const opening = deferred<void>();
    const open = vi.fn<Client["projectSessions"]["open"]>(() => opening.promise);
    using fixture = renderNavigation(open);
    expect(screen.getByPlaceholderText("Ask Cake to work in alpha…")).toBeDefined();
    await fixture.openSession("beta session");
    expect(open).toHaveBeenCalledWith(
      { sessionId: "beta", workingDirectory: "/beta" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const pane = () =>
      document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id");
    const status = () => screen.queryByRole("status", { name: "Loading messages in progress" });
    expect(pane()).toBe("alpha");
    expect(status()).not.toBeNull();
    await act(async () => opening.resolve());
    // Only a visible pane streams its transcript, so the validated session takes over first.
    expect(pane()).toBe("beta");
    expect(screen.queryByPlaceholderText(/^Ask Cake to work in/)).toBeNull();
    expect(status()).not.toBeNull();
    await fixture.hydrate("beta");
    expect(status()).toBeNull();
    expect(screen.getByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
    pressHistoryShortcut("back");
    expect(await screen.findByPlaceholderText("Ask Cake to work in alpha…")).toBeDefined();
    await fixture.openSession("beta session");
    expect(await screen.findByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
    const calls = open.mock.calls.length;
    await fixture.openSession("beta session");
    expect(open).toHaveBeenCalledTimes(calls);
  });

  it("shows each session's own transcript when entry IDs repeat, never the empty-session heading", async () => {
    // Entry IDs are local to a Pi session, so two loaded sessions can share them.
    const transcript = (text: string): ConversationSnapshot["parts"] => [
      {
        id: "entry-shared-text-0",
        entryId: "shared",
        renderKey: "user-shared-text-0",
        kind: "text",
        role: "user",
        text,
        status: "complete",
      },
    ];
    using fixture = renderNavigation();
    await fixture.hydrate("alpha", transcript("Alpha question"));
    expect(await screen.findByText("Alpha question")).toBeDefined();
    const emptyHeadings: string[] = [];
    const headings = new MutationObserver(() => {
      const heading = screen.queryByRole("heading", {
        name: /What should we build|What can I help/,
      });
      if (heading) emptyHeadings.push(heading.textContent ?? "");
    });
    headings.observe(document.body, { childList: true, subtree: true });
    await fixture.openSession("beta session");
    await fixture.hydrate("beta", transcript("Beta question"));
    expect(await screen.findByText("Beta question")).toBeDefined();
    expect(screen.queryByText("Alpha question")).toBeNull();
    await fixture.openSession("alpha session");
    expect(await screen.findByText("Alpha question")).toBeDefined();
    expect(screen.queryByText("Beta question")).toBeNull();
    headings.disconnect();
    expect(emptyHeadings).toEqual([]);
  });

  it("starts session processing before fading out and stays blank until hydration", async () => {
    const operations: string[] = [];
    const opening = deferred<void>();
    const open = vi.fn<Client["projectSessions"]["open"]>(() => {
      operations.push("open");
      return opening.promise;
    });
    using fixture = renderNavigation(open);
    const matchMedia = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({ ...matchMedia(query), matches: false }));
    let exit: Animation | undefined;
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: function (this: HTMLElement) {
        const animation = { cancel: vi.fn(), onfinish: null } as unknown as Animation;
        if (this.dataset.slot === "content-transition-outgoing") {
          operations.push("fade-out");
          exit = animation;
        } else if (this.dataset.slot === "content-transition-live") {
          operations.push("fade-in");
        }
        return animation;
      },
    });
    await fixture.openSession("beta session");
    expect(operations).toEqual(["open", "fade-out"]);
    await act(async () => exit!.onfinish?.call(exit!, {} as AnimationPlaybackEvent));
    const live = document.querySelector<HTMLElement>('[data-slot="content-transition-live"]')!;
    expect(live.classList.contains("opacity-0")).toBe(true);
    await act(async () => opening.resolve());
    expect(operations).toEqual(["open", "fade-out"]);
    expect(live.classList.contains("opacity-0")).toBe(true);
    await fixture.hydrate("beta");
    await waitFor(() =>
      expect(
        document
          .querySelector<HTMLElement>('[data-slot="content-transition-live"]')
          ?.classList.contains("opacity-0"),
      ).toBe(false),
    );
    expect(screen.getByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
  });

  it("reveals the requested chat after a hydration failure, reports it there, and lets the user retry", async () => {
    const opening = deferred<void>();
    const open = vi
      .fn<Client["projectSessions"]["open"]>()
      .mockReturnValueOnce(opening.promise)
      .mockResolvedValue(undefined);
    using fixture = renderNavigation(open);
    const matchMedia = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({ ...matchMedia(query), matches: false }));
    let exit: Animation | undefined;
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: function (this: HTMLElement) {
        const animation = { cancel: vi.fn(), onfinish: null } as unknown as Animation;
        if (this.dataset.slot === "content-transition-outgoing") exit = animation;
        return animation;
      },
    });
    await fixture.openSession("beta session");
    await act(async () => exit!.onfinish?.call(exit!, {} as AnimationPlaybackEvent));
    const live = document.querySelector<HTMLElement>('[data-slot="content-transition-live"]')!;
    expect(live.classList.contains("opacity-0")).toBe(true);
    await act(async () => opening.resolve());
    await fixture.failHydration("beta", "That session is no longer available");
    const pane = document.querySelector<HTMLElement>('[data-slot="session-pane"]')!;
    expect(pane.dataset.sessionId).toBe("beta");
    const alert = within(pane).getByRole("alert");
    expect(alert.textContent).toContain("That session is no longer available");
    const revealed = alert.closest<HTMLElement>('[data-slot="content-transition-live"]')!;
    expect(revealed.classList.contains("opacity-0")).toBe(false);
    expect(revealed.inert).not.toBe(true);
    expect(revealed.closest("[aria-hidden=true]")).toBeNull();
    await fixture.openSession("beta session");
    expect(within(pane).queryByRole("alert")).toBeNull();
    await fixture.hydrate("beta");
    expect(await screen.findByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
    expect(open).toHaveBeenCalledTimes(2);
    expect(
      document
        .querySelector<HTMLElement>('[data-slot="content-transition-live"]')
        ?.classList.contains("opacity-0"),
    ).toBe(false);
  });

  it("retains the current project after an open failure and lets the user retry", async () => {
    const open = vi
      .fn<Client["projectSessions"]["open"]>()
      .mockRejectedValueOnce(new Error("Session temporarily unavailable"))
      .mockResolvedValue(undefined);
    using fixture = renderNavigation(open);
    await fixture.openSession("beta session");
    expect(screen.getByPlaceholderText("Ask Cake to work in alpha…")).toBeDefined();
    await fixture.openSession("beta session");
    await fixture.hydrate("beta");
    expect(await screen.findByPlaceholderText("Ask Cake to work in beta…")).toBeDefined();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("reorders projects through drag and drop and retains that order when activity changes", async () => {
    using fixture = renderNavigation();
    const source = screen.getByRole("button", { name: "Open Project Chat for alpha" });
    const target = screen.getByRole("button", { name: "Open Project Chat for gamma" });
    const payload = new Map<string, string>();
    const dataTransfer = {
      types: ["application/x-cake-item"],
      setData: (type: string, value: string) => payload.set(type, value),
      getData: (type: string) => payload.get(type) ?? "",
    };
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.drop(target, { dataTransfer, clientY: 10 });
    fireEvent.dragEnd(source, { dataTransfer });
    const projectButtons = () =>
      screen
        .getAllByRole("button", { name: /^Open Project Chat for (alpha|beta|gamma)$/ })
        .map((button) => button.getAttribute("aria-label"));
    expect(projectButtons()).toEqual([
      "Open Project Chat for beta",
      "Open Project Chat for gamma",
      "Open Project Chat for alpha",
    ]);
    await fixture.changeActivity();
    expect(projectButtons()).toEqual([
      "Open Project Chat for beta",
      "Open Project Chat for gamma",
      "Open Project Chat for alpha",
    ]);
  });

  it("keeps project order stable when activity changes", async () => {
    using fixture = renderNavigation();
    const projectButtons = () =>
      screen
        .getAllByRole("button", { name: /^Open Project Chat for (alpha|beta|gamma)$/ })
        .map((button) => button.getAttribute("aria-label"));
    expect(projectButtons()).toEqual([
      "Open Project Chat for alpha",
      "Open Project Chat for beta",
      "Open Project Chat for gamma",
    ]);
    await fixture.changeActivity();
    expect(projectButtons()).toEqual([
      "Open Project Chat for alpha",
      "Open Project Chat for beta",
      "Open Project Chat for gamma",
    ]);
  });
});
