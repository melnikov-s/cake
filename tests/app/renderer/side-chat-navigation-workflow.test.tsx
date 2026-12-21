/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applySnapshot } from "r-state-tree";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import { ReviewThread } from "../../../src/renderer/models/ReviewThread";
import { applyDiscussionCatalogUpdate } from "../../../src/renderer/reducers/DiscussionReducer";
import {
  applyConversationSnapshot,
  applyConversationUpdate,
} from "../../../src/renderer/reducers/ConversationReducer";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";
import { inMessage } from "./message-queries";

beforeEach(() => {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const rect = measure.call(this);
      // A wide conversation area keeps the origin and side chat paired.
      return this.getAttribute("data-slot") === "side-chat-layout" ? { ...rect, width: 900 } : rect;
    },
  );
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("matchMedia", (query: string) => ({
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function snapshot(sessionId: string, text: string): ConversationSnapshot {
  return {
    sessionId,
    sessionFile: `/sessions/${sessionId}.jsonl`,
    parts: [
      { id: `${sessionId}-answer`, kind: "text", role: "assistant", text, status: "complete" },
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
  };
}

it.each(["alpha", CAKE_CHAT_SESSION_ID, `project-chat:${"1".repeat(64)}`])(
  "opens a side chat of %s beside its actual origin through tree, history and session links",
  async (parentSessionId) => {
    using fixture = renderAppShellNavigation({}, { history: ["beta"], transcriptViewport: true });
    const timestamp = new Date(0).toISOString();
    await act(async () => {
      if (parentSessionId.startsWith("project-chat:")) {
        applySnapshot(fixture.models.cakeChatCatalog, {
          loaded: true,
          sessions: [
            {
              sessionId: parentSessionId,
              title: "Project Chat",
              projectPath: "/alpha",
              createdAt: timestamp,
              modifiedAt: timestamp,
              messageCount: 1,
              resolved: false,
              unread: false,
            },
          ],
        });
      }
      const parent =
        parentSessionId === "alpha"
          ? fixture.root.sessionRegistry.findSession(parentSessionId)!
          : fixture.root.cakeChatCollectionStore.registry.load(parentSessionId);
      applyConversationSnapshot(
        parent.model,
        snapshot(parentSessionId, "Origin conversation body"),
      );
      parent.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
        kind: "top",
      });
      const thread = ReviewThread.create({
        parentSessionId,
        id: "side-thread",
        title: "Selected side conversation",
        sidecarSessionId: "selected-sidecar",
        workingDirectory: "/alpha",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      thread.anchor = {
        ...thread.anchor,
        view: "session",
        selectedText: "Selected side conversation",
      };
      const catalog = fixture.models.discussionCatalog(parentSessionId);
      catalog.metadataLoaded = true;
      catalog.threads.push(thread);
      catalog.metadata.push({
        id: thread.id,
        parentSessionId,
        sidecarSessionId: thread.sidecarSessionId,
        workingDirectory: "/alpha",
        title: "Selected side conversation",
        running: false,
        status: "open",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      // A Project Session shows a side chat only after its live sidecar snapshot (ff3925f4).
      applyConversationUpdate(
        fixture.models.discussionConversation("selected-sidecar", "/alpha", parentSessionId),
        {
          _tag: "Snapshot",
          revision: 1,
          snapshot: snapshot("selected-sidecar", "Separate side conversation body"),
        },
      );
      await fixture.root.navigationStore.openConversationTarget({
        kind: parentSessionId === "alpha" ? "project-session" : "cake-chat",
        sessionId: parentSessionId,
      });
    });
    act(() =>
      fixture.root.discussionNavigationStore
        .session("selected-sidecar")!
        .chatStore.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" }),
    );
    await fixture.user.click(
      await screen.findByRole("button", { name: "Conversation options (1 side chat)" }),
    );
    await fixture.user.click(
      await screen.findByRole("button", { name: "Selected side conversation" }),
    );
    let paneTitle = "Selected side conversation";
    const assertSplit = async () => {
      const panel = await screen.findByRole("complementary", {
        name: paneTitle,
      });
      expect(screen.getByRole("separator", { name: "Resize side chat" })).toBeTruthy();
      expect(await within(panel).findByText("Separate side conversation body")).toBeTruthy();
      expect(screen.getByText("Origin conversation body", inMessage)).toBeTruthy();
      expect(within(panel).queryByText("Origin conversation body")).toBeNull();
      const breadcrumb = within(
        screen.getByRole("navigation", {
          name:
            parentSessionId === "alpha"
              ? "Conversation identity"
              : parentSessionId === CAKE_CHAT_SESSION_ID
                ? "Conversation breadcrumb"
                : "Project identity",
        }),
      );
      const ownerTitle =
        parentSessionId === "alpha"
          ? "alpha conversation"
          : parentSessionId === CAKE_CHAT_SESSION_ID
            ? "Cake Chat"
            : "alpha";
      expect(
        breadcrumb.getByRole("button", { name: ownerTitle }).getAttribute("aria-current"),
      ).toBe("page");
      expect(fixture.root.conversationNavigatorStore.selectedKey).toBe(
        fixture.root.conversationNavigatorStore
          .lineageForTarget({
            kind: parentSessionId === "alpha" ? "project-session" : "cake-chat",
            sessionId: parentSessionId,
          })
          .at(-1)?.key,
      );
      expect(within(panel).getByRole("combobox", { name: "Reply to side chat" })).toBeTruthy();
      return panel;
    };
    let panel = await assertSplit();
    const splitter = screen.getByRole("separator", { name: "Resize side chat" });
    const originalWidth = Number(splitter.getAttribute("aria-valuenow"));
    act(() => splitter.focus());
    await fixture.user.keyboard("{ArrowRight}");
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(originalWidth - 16);
    const resizedWidth = splitter.getAttribute("aria-valuenow");
    await fixture.user.type(within(panel).getByRole("combobox"), "Only the side draft");
    expect(
      screen.getByRole("combobox", {
        name:
          parentSessionId === "alpha"
            ? "Message"
            : parentSessionId === CAKE_CHAT_SESSION_ID
              ? "Message Cake Chat"
              : "Message Project Chat",
      }),
    ).toHaveProperty("value", "");

    await fixture.selectSession("beta");
    // The artifact cover exposes shell history; workbench Back traverses pane-local history first.
    await fixture.user.click(
      within(screen.getByRole("navigation", { name: "Projects and global utilities" })).getByRole(
        "button",
        { name: "Artifacts" },
      ),
    );
    expect(fixture.root.appShellStore.canGoBack).toBe(true);
    await fixture.pressHistory("back");
    await waitFor(() =>
      expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe(parentSessionId),
    );
    panel = await assertSplit();
    expect(within(panel).getByRole("combobox")).toHaveProperty("value", "Only the side draft");
    // The utility-model result arrives independently of navigation and updates the open pane.
    paneTitle = "Collision retry";
    act(() => {
      const catalog = fixture.models.discussionCatalog(parentSessionId);
      const thread = catalog.threads[0]!;
      applyDiscussionCatalogUpdate(catalog, parentSessionId, {
        _tag: "Event",
        revision: 2,
        parentSessionId,
        event: {
          _tag: "Replaced",
          threads: [
            {
              id: thread.id,
              title: paneTitle,
              workingDirectory: thread.workingDirectory,
              parentSessionId,
              sidecarSessionId: thread.sidecarSessionId,
              anchor: thread.anchor,
              parts: [],
              status: "open",
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
        },
      });
      catalog.metadata.splice(0, 1, { ...catalog.metadata[0]!, title: paneTitle });
    });
    panel = await assertSplit();
    expect(within(panel).getByRole("combobox")).toHaveProperty("value", "Only the side draft");
    // Close hides the pane without resolving it, so its exact link remains reopenable.
    await fixture.user.click(within(panel).getByRole("button", { name: "Close side chat" }));
    expect(await screen.findByText("Origin conversation body", inMessage)).toBeTruthy();

    // Session links and app open-session requests share this navigation intent.
    await act(async () => {
      await fixture.root.navigationStore.openSessionLink(
        "selected-sidecar",
        "selected-sidecar-answer",
      );
    });
    panel = await assertSplit();
    expect(
      screen.getByRole("separator", { name: "Resize side chat" }).getAttribute("aria-valuenow"),
    ).toBe(resizedWidth);
    expect(within(panel).getByRole("combobox")).toHaveProperty("value", "Only the side draft");
    await waitFor(() =>
      expect(
        fixture.root.discussionNavigationStore.session("selected-sidecar")!.chatStore
          .transcriptInteraction.selectedMessageId,
      ).toBe("selected-sidecar-answer"),
    );
  },
);
