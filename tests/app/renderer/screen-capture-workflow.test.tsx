/** @vitest-environment jsdom */
import { act, screen, waitFor, within } from "@testing-library/react";
import { applySnapshot } from "r-state-tree";
import { describe, expect, it, vi } from "vitest";
import { Schema } from "effect";
import { CapturePreferences } from "../../../src/contracts/desktop/screen-capture-data";
import type { Client } from "../../../src/renderer/client/Client";
import {
  applyConversationUpdate,
  applyDiscussionSessionUpdate,
} from "../../../src/renderer/reducers/ConversationReducer";
import { applyDiscussionCatalogUpdate } from "../../../src/renderer/reducers/DiscussionReducer";
import type { DiscussionThread } from "../../../src/contracts/discussion-sessions/discussion-session-data";
import { applySubagentUpdate } from "./fixtures/subagent-projection-fixture";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { workerActivity } from "./subagent-activity-workflow-fixture";
import { SubagentHandleId } from "../../../src/contracts/subagents/subagent-data";
import { CakeChatSummary } from "../../../src/renderer/models/CakeChatSummary";
import { applyAutomationCatalogUpdate } from "../../../src/renderer/reducers/AutomationReducer";
import { automationSession, automationSummary } from "./fixtures/automation-fixtures";
import { formatHotkey } from "../../../src/renderer/lib/hotkeys";
import { sessionSummary } from "./fixtures/catalog-fixtures";
import {
  emptyConversation,
  installCaptureDom,
  png,
  projectChatId,
  renderCapture,
  type CaptureFixtureCompletion,
} from "./screen-capture-workflow-fixture";

const dom = installCaptureDom();

function expectExistingDraft() {
  const input = screen.getByRole("combobox", { name: "Message" });
  if (!(input instanceof HTMLTextAreaElement)) throw new Error("Expected chat composer");
  expect(input.value).toBe("Existing draft");
}
const navigator = () => screen.getByRole("complementary", { name: "Workspace" });
async function showSessions(fixture: ReturnType<typeof renderCapture>) {
  await fixture.user.click(
    within(navigator()).getByRole("button", { name: /^(?:Project|All) Sessions,/ }),
  );
}
const popup = () => screen.getByRole("dialog", { name: "Screenshot destination" });
const rowIds = (scope: HTMLElement) =>
  [...scope.querySelectorAll(".session-item")]
    .map((row) => row.getAttribute("data-session-id"))
    .filter((id) => id === "alpha" || id === "beta");
async function begin(fixture: ReturnType<typeof renderCapture>) {
  await fixture.user.click(screen.getByRole("button", { name: "Capture screenshot" }));
  await screen.findByRole("toolbar", { name: "Screen capture tools" });
}
async function openMenu(fixture: ReturnType<typeof renderCapture>) {
  await fixture.user.click(screen.getByRole("button", { name: "Screenshot destination" }));
  return within(popup());
}
async function inspectCaptureWorker(
  fixture: ReturnType<typeof renderCapture>,
  destination: { kind: "project-session" | "cake-chat"; sessionId: string },
) {
  const { sessionId } = destination;
  const handleId = SubagentHandleId.make(crypto.randomUUID());
  await act(async () => {
    if (destination.kind === "cake-chat") {
      if (!fixture.models.cakeChatCatalog.find(sessionId))
        fixture.models.cakeChatCatalog.sessions.push(
          CakeChatSummary.create({
            sessionId,
            title: "Cake Chat",
            createdAt: "2026-01-01T00:00:00Z",
            modifiedAt: "2026-01-01T00:00:00Z",
            messageCount: 0,
            resolved: false,
            unread: false,
          }),
        );
      await fixture.root.navigationStore.openCakeChat(sessionId);
    } else fixture.select(sessionId);
    applySubagentUpdate(fixture.models.subagentCatalog(sessionId), sessionId, {
      _tag: "Snapshot",
      revision: 1,
      parentSessionId: sessionId,
      activities: [
        workerActivity({
          handleId,
          parentSessionId: sessionId,
          status: "complete",
          streaming: false,
          released: true,
          task: "Read-only capture investigation",
        }),
      ],
      backgroundActive: false,
    });
    await fixture.root.navigationStore.openSubagentLink(sessionId, handleId);
    fixture.root.appShellStore.recordConversationInteraction(destination);
  });
  const owner =
    destination.kind === "cake-chat"
      ? fixture.root.cakeChatCollectionStore.registry.find(sessionId)!
      : fixture.root.sessionRegistry.findSession(sessionId)!;
  expect(owner.conversationSessionStore.sideChatStore.target?.navigationTarget).toEqual({
    kind: "subagent",
    sessionId,
    handleId,
  });
  return owner;
}

describe("Screen capture attachment destinations", () => {
  it.each(
    (["project-session", "cake-chat"] as const).flatMap((kind) =>
      (["normal", "browser", "vscode"] as const).flatMap((mode) =>
        [1200, 600].map((width) => ({ kind, mode, width })),
      ),
    ),
  )(
    "reveals the $kind composer in $mode at $width px without dismissing a visible human Side Chat",
    async ({ kind, mode, width }) => {
      dom.chatWidth = width;
      const destination = { kind, sessionId: kind === "cake-chat" ? projectChatId : "alpha" };
      using fixture = renderCapture(async () => ({
        annotationColor: "pink",
        capture: { data: png, annotationText: "", destination },
      }));
      const owner =
        kind === "cake-chat"
          ? fixture.root.cakeChatCollectionStore.registry.find(projectChatId)!
          : fixture.root.sessionRegistry.findSession("alpha")!;
      const thread: DiscussionThread = {
        id: "capture-side-chat",
        title: "Human Side Chat",
        sidecarSessionId: "capture-sidecar",
        parentSessionId: destination.sessionId,
        workingDirectory: "/project",
        anchor: {
          path: `session:${destination.sessionId}`,
          view: "session",
          start: { diffLine: 0 },
          end: { diffLine: 0 },
          selectedText: "",
          contextBefore: "",
          contextAfter: "",
          diff: "",
        },
        parts: [],
        status: "open",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      await act(async () => {
        applyDiscussionSessionUpdate(
          fixture.models.discussionConversation(
            "capture-sidecar",
            "/project",
            destination.sessionId,
          ),
          "capture-sidecar",
          {
            _tag: "Snapshot",
            revision: 1,
            snapshot: {
              identity: {
                _tag: "DiscussionSession",
                sessionId: "capture-sidecar",
                parentSessionId: destination.sessionId,
              },
              conversation: emptyConversation("capture-sidecar"),
            },
          },
        );
        applyDiscussionCatalogUpdate(
          fixture.models.discussionCatalog(destination.sessionId),
          destination.sessionId,
          {
            _tag: "Snapshot",
            revision: 1,
            parentSessionId: destination.sessionId,
            threads: [thread],
          },
        );
        if (kind === "cake-chat") await fixture.root.navigationStore.openCakeChat(projectChatId);
        else fixture.select("alpha");
        owner.showPresentation(mode);
        fixture.root.workspaceNavigatorStore.showChat();
      });
      await fixture.user.click(screen.getByRole("button", { name: "Side chats, 1 open" }));
      await fixture.user.click(
        within(screen.getByRole("dialog", { name: "Open side chats" })).getByRole("button", {
          name: "Human Side Chat",
        }),
      );
      const sideChat = owner.conversationSessionStore.sideChatStore;
      const panel = sideChat.target;
      const sideInput = within(
        screen.getByRole("complementary", { name: "Human Side Chat" }),
      ).getByRole("combobox");
      await fixture.user.type(sideInput, "Retained side draft");
      expect(sideChat.primaryChatVisible).toBe(width >= 860);
      const draft = owner.conversationSessionStore.composerStore.draftStore;
      const beforeFocus = draft.focusRequestRevision;
      await act(() => fixture.capture.capture());
      expect(fixture.root.appShellStore.activeConversation).toEqual(destination);
      expect(owner.presentationMode).toBe(mode);
      expect(draft.attachments).toEqual([expect.objectContaining({ kind: "image", data: png })]);
      expect(draft.focusRequestRevision).toBeGreaterThan(beforeFocus);
      expect(sideChat.target).toBe(width >= 860 ? panel : undefined);
      expect(panel?.chatStore?.draft).toBe("Retained side draft");
      expect(fixture.models.discussionCatalog(destination.sessionId).threads[0]?.status).toBe(
        "open",
      );
      expect(
        screen.getByRole("combobox", {
          name: kind === "cake-chat" ? "Message Project Chat" : "Message",
        }),
      ).toBeDefined();
      expect(fixture.prompt).not.toHaveBeenCalled();
    },
  );

  it.each([
    { label: "Project Chat", kind: "cake-chat", sessionId: projectChatId },
    { label: "global Cake Chat", kind: "cake-chat", sessionId: CAKE_CHAT_SESSION_ID },
    { label: "Project Session", kind: "project-session", sessionId: "alpha" },
  ] as const)(
    "returns from a read-only subagent to the $label attachment composer",
    async ({ kind, sessionId }) => {
      const destination = { kind, sessionId };
      using fixture = renderCapture(async (routing) => ({
        annotationColor: "pink",
        capture: { data: png, annotationText: "", destination: routing.defaultDestination! },
      }));
      const owner = await inspectCaptureWorker(fixture, destination);
      const draft = owner.conversationSessionStore.composerStore.draftStore;
      act(() => draft.setText("Destination draft"));
      const beforeFocus = draft.focusRequestRevision;
      expect(screen.getByRole("region", { name: "Read-only capture investigation" })).toBeDefined();
      await act(() => fixture.capture.capture());
      expect(fixture.startScreenCapture.mock.calls[0]![0].defaultDestination).toEqual(destination);
      expect(fixture.root.appShellStore.activeConversation).toEqual(destination);
      expect(owner.conversationSessionStore.sideChatStore.target).toBeUndefined();
      expect(screen.queryByRole("region", { name: "Read-only capture investigation" })).toBeNull();
      expect(
        screen.getByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ }),
      ).toBeDefined();
      expect(draft.text).toBe("Destination draft");
      expect(draft.attachments).toEqual([expect.objectContaining({ kind: "image", data: png })]);
      expect(draft.focusRequestRevision).toBeGreaterThan(beforeFocus);
      expect(fixture.root.appShellStore.lastInteractedConversation).toEqual(destination);
      expect(fixture.prompt).not.toHaveBeenCalled();
    },
  );

  it("honors an explicit different destination without closing the source inspection or attaching to its parent", async () => {
    const destination = { kind: "project-session" as const, sessionId: "beta" };
    using fixture = renderCapture(async () => ({
      annotationColor: "pink",
      capture: { data: png, annotationText: "", destination },
    }));
    const target = await inspectCaptureWorker(fixture, destination);
    const sourceDestination = { kind: "cake-chat" as const, sessionId: projectChatId };
    const source = await inspectCaptureWorker(fixture, sourceDestination);
    const sourcePanel = source.conversationSessionStore.sideChatStore.target;
    await act(() => fixture.capture.capture());
    expect(fixture.startScreenCapture.mock.calls[0]![0].defaultDestination).toEqual(
      sourceDestination,
    );
    expect(fixture.root.appShellStore.activeConversation).toEqual(destination);
    expect(target.conversationSessionStore.sideChatStore.target).toBeUndefined();
    expect(target.conversationSessionStore.composerStore.draftStore.attachments).toEqual([
      expect.objectContaining({ kind: "image", data: png }),
    ]);
    expect(source.conversationSessionStore.sideChatStore.target).toBe(sourcePanel);
    expect(source.conversationSessionStore.composerStore.draftStore.attachments).toEqual([]);
    expect(fixture.root.appShellStore.lastInteractedConversation).toEqual(sourceDestination);
  });

  it.each(["cancel", "failure", "unavailable", "full"] as const)(
    "retains the inspected worker and destination draft on %s",
    async (outcome) => {
      const destination = { kind: "cake-chat" as const, sessionId: projectChatId };
      using fixture = renderCapture(async () => {
        if (outcome === "failure") throw new Error("Capture failed");
        if (outcome === "cancel") return { annotationColor: "pink" };
        return {
          annotationColor: "pink",
          capture: {
            data: png,
            annotationText: "",
            destination:
              outcome === "unavailable" ? { ...destination, sessionId: "missing" } : destination,
          },
        };
      });
      const owner = await inspectCaptureWorker(fixture, destination);
      const draft = owner.conversationSessionStore.composerStore.draftStore;
      const panel = owner.conversationSessionStore.sideChatStore.target;
      const existing = Array.from({ length: outcome === "full" ? 20 : 1 }, (_, index) => ({
        kind: "file" as const,
        name: `keep-${index}.txt`,
        path: `/keep-${index}.txt`,
      }));
      act(() => {
        draft.setText("Keep draft");
        draft.appendAttachments(existing);
      });
      const beforeFocus = draft.focusRequestRevision;
      await act(() => fixture.capture.capture());
      expect(owner.conversationSessionStore.sideChatStore.target).toBe(panel);
      expect(draft.text).toBe("Keep draft");
      expect(draft.attachments).toEqual(existing);
      expect(draft.focusRequestRevision).toBe(beforeFocus);
      expect(fixture.root.appShellStore.activeConversation).toEqual(destination);
    },
  );

  it("completes only in the originating window when another window views the same destination", async () => {
    const completion = Promise.withResolvers<CaptureFixtureCompletion>();
    using origin = renderCapture(async () => completion.promise);
    using other = renderCapture();
    const destination = { kind: "cake-chat" as const, sessionId: projectChatId };
    const source = await inspectCaptureWorker(origin, destination);
    const otherOwner = await inspectCaptureWorker(other, destination);
    const otherPanel = otherOwner.conversationSessionStore.sideChatStore.target;
    const otherDraft = otherOwner.conversationSessionStore.composerStore.draftStore;
    const otherFocus = otherDraft.focusRequestRevision;
    let capturing: Promise<void>;
    act(() => {
      capturing = origin.capture.capture();
    });
    // Changing the other window's view while capture is open cannot redirect completion.
    act(() => other.root.appShellStore.showSettings());
    await act(async () => {
      completion.resolve({
        annotationColor: "pink",
        capture: { data: png, annotationText: "", destination },
      });
      await capturing!;
    });
    expect(source.conversationSessionStore.sideChatStore.target).toBeUndefined();
    expect(source.conversationSessionStore.composerStore.draftStore.attachments).toHaveLength(1);
    expect(origin.root.appShellStore.activeConversation).toEqual(destination);
    expect(other.root.appShellStore.selection).toEqual({ kind: "settings" });
    expect(otherOwner.conversationSessionStore.sideChatStore.target).toBe(otherPanel);
    expect(otherDraft.attachments).toEqual([]);
    expect(otherDraft.focusRequestRevision).toBe(otherFocus);
    expect(other.startScreenCapture).not.toHaveBeenCalled();
  });

  it.each(
    (["normal", "vscode", "browser"] as const).flatMap((mode) =>
      (["sessions", "todos", "chat"] as const).map((tab) => ({ mode, tab })),
    ),
  )("reveals destination Chat from $tab while retaining $mode mode", async ({ mode, tab }) => {
    const destination = { kind: "project-session" as const, sessionId: "beta" };
    using fixture = renderCapture(async () => ({
      annotationColor: "pink",
      capture: { data: png, annotationText: "", destination },
    }));
    const target = fixture.root.sessionRegistry.findSession("beta")!;
    const draft = target.conversationSessionStore.composerStore.draftStore;
    const existing = { kind: "file" as const, name: "keep.txt", path: "/keep.txt" };
    act(() => {
      target.showPresentation(mode);
      target.toggleWorkspaceChatSidebar(); // Capture must also reveal a closed companion.
      draft.setText("Target draft");
      draft.appendAttachments([existing]);
      fixture.root.workspaceNavigatorStore.show(tab === "chat" ? "sessions" : tab);
      if (tab === "chat") fixture.root.workspaceNavigatorStore.showChat();
    });
    await act(() => fixture.capture.capture());
    expect(fixture.root.appShellStore.activeConversation).toEqual(destination);
    expect(fixture.root.workspaceNavigatorStore.companionTab).toBe("chat");
    expect(target.presentationMode).toBe(mode);
    if (mode !== "normal") expect(target.workspaceChatSidebarVisible).toBe(true);
    expect(draft.text).toBe("Target draft");
    expect(draft.attachments).toEqual([
      existing,
      expect.objectContaining({ kind: "image", data: png }),
    ]);
    expect(draft.focusRequestRevision).toBeGreaterThan(0);
    expect(
      fixture.root.sessionRegistry.findSession("alpha")!.conversationSessionStore.composerStore
        .draftStore.text,
    ).toBe("Existing draft");
    expect(fixture.prompt).not.toHaveBeenCalled();
    // Ordinary navigation does not acquire the capture-only Chat selection policy.
    act(() => {
      fixture.root.workspaceNavigatorStore.show("sessions");
      fixture.select("alpha");
    });
    expect(fixture.root.workspaceNavigatorStore.companionTab).toBe("sessions");
  });

  it.each(["normal", "vscode", "browser"] as const)(
    "reveals Project Chat from Todos while retaining %s mode",
    async (mode) => {
      using fixture = renderCapture(async () => ({
        annotationColor: "pink",
        capture: {
          data: png,
          annotationText: "",
          destination: { kind: "cake-chat", sessionId: projectChatId },
        },
      }));
      const target = fixture.root.cakeChatCollectionStore.registry.find(projectChatId)!;
      act(() => {
        target.showPresentation(mode);
        fixture.root.workspaceNavigatorStore.show("todos");
      });
      await act(() => fixture.capture.capture());
      expect(fixture.root.appShellStore.activeConversation).toEqual({
        kind: "cake-chat",
        sessionId: projectChatId,
      });
      expect(fixture.root.workspaceNavigatorStore.companionTab).toBe("chat");
      expect(target.presentationMode).toBe(mode);
      expect(target.conversationSessionStore.composerStore.draftStore.attachments).toEqual([
        expect.objectContaining({ kind: "image", data: png }),
      ]);
      expect(fixture.prompt).not.toHaveBeenCalled();
    },
  );

  it("selects Chat after delayed destination hydration and keeps it through later snapshots", async () => {
    using fixture = renderCapture(async () => ({
      annotationColor: "pink",
      capture: {
        data: png,
        annotationText: "",
        destination: { kind: "project-session", sessionId: "gamma" },
      },
    }));
    fixture.openSession.mockResolvedValue(undefined);
    act(() => fixture.root.workspaceNavigatorStore.show("sessions"));
    let capturing: Promise<void>;
    act(() => {
      capturing = fixture.capture.capture();
    });
    await waitFor(() => expect(fixture.root.sessionRegistry.findSession("gamma")).toBeDefined());
    expect(fixture.root.appShellStore.selection).toEqual({ kind: "settings" });
    expect(fixture.root.workspaceNavigatorStore.companionTab).toBe("sessions");
    await act(async () => {
      fixture.root.sessionRegistry.findSession("gamma")!.showPresentation("browser");
      applyConversationUpdate(fixture.models.projectConversation("gamma", "/other"), {
        _tag: "Snapshot",
        revision: 1,
        snapshot: emptyConversation("gamma"),
      });
      await capturing!;
      applyConversationUpdate(fixture.models.projectConversation("gamma", "/other"), {
        _tag: "Snapshot",
        revision: 2,
        snapshot: emptyConversation("gamma"),
      });
    });
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("gamma");
    expect(fixture.root.workspaceNavigatorStore.companionTab).toBe("chat");
    expect(fixture.root.sessionRegistry.findSession("gamma")!.presentationMode).toBe("browser");
    expect(
      fixture.root.sessionRegistry.findSession("gamma")!.conversationSessionStore.composerStore
        .draftStore.attachments,
    ).toEqual([expect.objectContaining({ kind: "image", data: png })]);
  });

  it.each(
    (["sessions", "todos", "chat"] as const).flatMap((tab) =>
      (["cancel", "failure", "unavailable", "full"] as const).map((outcome) => ({ tab, outcome })),
    ),
  )("keeps $tab and existing draft/attachments on $outcome", async ({ tab, outcome }) => {
    using fixture = renderCapture(async () => {
      if (outcome === "failure") throw new Error("Capture failed");
      if (outcome === "cancel") return { annotationColor: "pink" };
      return {
        annotationColor: "pink",
        capture: {
          data: png,
          annotationText: "",
          destination: {
            kind: "project-session",
            sessionId: outcome === "full" ? "alpha" : "missing",
          },
        },
      };
    });
    const draft =
      fixture.root.sessionRegistry.findSession("alpha")!.conversationSessionStore.composerStore
        .draftStore;
    const existing = Array.from({ length: outcome === "full" ? 20 : 1 }, (_, index) => ({
      kind: "file" as const,
      name: `keep-${index}.txt`,
      path: `/keep-${index}.txt`,
    }));
    act(() => {
      draft.appendAttachments(existing);
      fixture.root.workspaceNavigatorStore.show(tab === "chat" ? "sessions" : tab);
      if (tab === "chat") fixture.root.workspaceNavigatorStore.showChat();
    });
    await act(() => fixture.capture.capture());
    expect(fixture.root.workspaceNavigatorStore.companionTab).toBe(tab);
    expect(fixture.root.appShellStore.selection).toEqual({ kind: "settings" });
    expect(draft.text).toBe("Existing draft");
    expect(draft.attachments).toEqual(existing);
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("keeps the last editable interaction when an automation is opened", async () => {
    using fixture = renderCapture();
    const base = automationSession();
    const run = automationSession({
      identity: {
        ...base.identity,
        context: { _tag: "Project", projectPath: "/project" },
        workingDirectory: "/project",
      },
    });
    await act(async () => {
      applyAutomationCatalogUpdate(fixture.models.automations, {
        _tag: "Snapshot",
        snapshot: {
          revision: 1,
          automations: [
            automationSummary({
              context: { _tag: "Project", projectPath: "/project" },
              activity: { runningSessions: 1, queuedOccurrences: 0 },
            }),
          ],
          unresolvedSessions: [run],
        },
      });
      await fixture.root.navigationStore.openAutomationSession(run.identity.sessionId);
      fixture.root.appShellStore.showSettings();
    });
    await begin(fixture);
    expect(fixture.startScreenCapture.mock.calls[0]![0].defaultDestination).toEqual({
      kind: "project-session",
      sessionId: "alpha",
    });
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("selects Project Chat on the first screen without navigating until completion", async () => {
    using fixture = renderCapture();
    await begin(fixture);
    const menu = await openMenu(fixture);
    await fixture.user.click(menu.getByRole("button", { name: "Collapse Project" }));
    expect(fixture.root.appShellStore.selection).toEqual({ kind: "settings" });
    await fixture.user.click(menu.getByRole("button", { name: "Open Project Chat for Project" }));
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    await screen.findByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ });
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "cake-chat",
      sessionId: projectChatId,
    });
    expect(fixture.openSession).not.toHaveBeenCalled();
  });

  it("chooses the destination on the first native screen, then attaches pixels and annotation text without another step", async () => {
    using fixture = renderCapture();
    await begin(fixture);
    Schema.decodeUnknownSync(CapturePreferences)(fixture.startScreenCapture.mock.calls[0]![0]);
    const menu = await openMenu(fixture);
    await fixture.user.click(menu.getByRole("button", { name: /^Session B / }));
    expect(screen.getByRole("button", { name: "Screenshot destination" }).textContent).toContain(
      "Session B",
    );
    expect(fixture.root.appShellStore.selection).toEqual({ kind: "settings" });
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    expect(
      await screen.findByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ }),
    ).toBeDefined();
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("beta");
    expect(fixture.prompt).not.toHaveBeenCalled();
    act(() => fixture.select("alpha"));
    expectExistingDraft();
  });

  it("defaults to the most recently user-interacted conversation, not a programmatic open or screenshot choice", async () => {
    using fixture = renderCapture();
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    await showSessions(fixture);
    await fixture.user.click(within(navigator()).getByRole("button", { name: /^Session B / }));
    await waitFor(() =>
      expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("beta"),
    );
    act(() => {
      fixture.select("alpha"); // same navigation used by programmatic opens
      fixture.root.appShellStore.showSettings();
    });
    await begin(fixture);
    expect(screen.getByRole("button", { name: "Screenshot destination" }).textContent).toContain(
      "Session B",
    );
    const menu = await openMenu(fixture);
    // Only the preselected destination's project opens; the rest start collapsed.
    expect(menu.getByRole("button", { name: "Collapse Project" }).ariaExpanded).toBe("true");
    expect(menu.getByRole("button", { name: "Expand Other Project" }).ariaExpanded).toBe("false");
    expect(menu.queryByRole("button", { name: /^Session C / })).toBeNull();
    await fixture.user.click(menu.getByRole("button", { name: "Expand Other Project" }));
    await fixture.user.click(menu.getByRole("button", { name: /^Session C / }));
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    await screen.findByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ });
    await fixture.user.click(screen.getByRole("button", { name: "Settings" }));
    await begin(fixture);
    expect(screen.getByRole("button", { name: "Screenshot destination" }).textContent).toContain(
      "Session B",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("updates interaction from the conversation pane, including an already-focused pane", async () => {
    using fixture = renderCapture();
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    act(() => fixture.select("beta"));
    await fixture.user.click(screen.getByRole("combobox", { name: "Message" }));
    await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Hello");
    await fixture.user.click(screen.getByRole("button", { name: "Settings" }));
    await begin(fixture);
    expect(screen.getByRole("button", { name: "Screenshot destination" }).textContent).toContain(
      "Session B",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("isolates project and family disclosures in both directions and retains menu state on reopening", async () => {
    using fixture = renderCapture();
    act(() =>
      applySnapshot(fixture.models.sessionCatalog, {
        sessions: [
          sessionSummary({
            sessionId: "beta",
            title: "Parent",
            projectPath: "/project",
            familyChildSessionIds: ["alpha"],
            familyDepth: 0,
          }),
          sessionSummary({
            sessionId: "alpha",
            title: "Child",
            projectPath: "/project",
            familyParentSessionId: "beta",
            familyDepth: 1,
          }),
        ],
      }),
    );
    await begin(fixture);
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    await showSessions(fixture);
    expect(within(navigator()).queryByRole("button", { name: "Collapse Project" })).toBeNull();
    await fixture.user.click(within(navigator()).getByRole("button", { name: "Collapse Parent" }));
    expect(rowIds(navigator())).toEqual(["beta"]);
    let menu = await openMenu(fixture);
    expect(rowIds(popup())).toEqual(["beta", "alpha"]); // never seeded from sidebar disclosures
    await fixture.user.click(menu.getByRole("button", { name: "Collapse children of Parent" }));
    await fixture.user.click(screen.getByRole("button", { name: "Screenshot destination" }));
    await fixture.user.click(within(navigator()).getByRole("button", { name: "Expand Parent" }));
    menu = await openMenu(fixture);
    expect(rowIds(popup())).toEqual(["beta"]);
    expect(rowIds(navigator())).toEqual(["beta", "alpha"]);
    await fixture.user.click(menu.getByRole("button", { name: "Expand children of Parent" }));
    await fixture.user.click(menu.getByRole("button", { name: "Collapse children of Parent" }));
    expect(rowIds(navigator())).toEqual(["beta", "alpha"]);
    await fixture.user.click(menu.getByRole("button", { name: "Collapse Project" }));
    expect(rowIds(navigator())).toEqual(["beta", "alpha"]);
    await fixture.user.click(screen.getByRole("button", { name: "Screenshot destination" }));
    menu = await openMenu(fixture);
    expect(menu.getByRole("button", { name: "Expand Project" })).toBeDefined();
    expect(rowIds(popup())).toEqual([]);
    await fixture.user.click(screen.getByRole("button", { name: "Screenshot destination" }));
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("attaches directly to the unsent interacted pane and preserves its existing draft", async () => {
    using fixture = renderCapture(undefined, true);
    await begin(fixture);
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    await screen.findByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ });
    expectExistingDraft();
    expect(fixture.openSession).not.toHaveBeenCalled();
  });

  it.each(["resolved", "missing"] as const)(
    "revalidates a %s destination before attaching",
    async (state) => {
      using fixture = renderCapture();
      await begin(fixture);
      act(() => {
        const session = fixture.models.sessionCatalog.sessions.find(
          (s) => s.sessionId === "alpha",
        )!;
        if (state === "resolved") session.resolved = true;
        else
          fixture.models.sessionCatalog.sessions.splice(
            fixture.models.sessionCatalog.sessions.indexOf(session),
            1,
          );
      });
      await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
      expect(await screen.findByText("The destination chat is no longer editable.")).toBeDefined();
      expect(fixture.prompt).not.toHaveBeenCalled();
    },
  );

  it("does not redirect an unavailable batch and can explicitly end it without attaching", async () => {
    using fixture = renderCapture();
    const draft = (id: string) =>
      fixture.root.sessionRegistry.findSession(id)!.conversationSessionStore.composerStore
        .draftStore;
    const annotate = async () => {
      await fixture.user.click(screen.getByRole("button", { name: "Annotate" }));
      act(() => {
        fixture.overlayStore.begin({ x: 100, y: 150 });
        fixture.overlayStore.end({ x: 200, y: 250 });
      });
    };
    await begin(fixture);
    await fixture.user.click(screen.getByRole("button", { name: "Open note after drawing" }));
    await annotate();
    await fixture.user.click(
      (await openMenu(fixture)).getByRole("button", { name: "Attach & next" }),
    );
    await waitFor(() => expect(fixture.capture.busy).toBe(false));
    expect(draft("alpha").text).toContain("1. (No text)");
    act(() => {
      fixture.models.sessionCatalog.sessions.find(
        (session) => session.sessionId === "alpha",
      )!.resolved = true;
      fixture.select("beta");
      fixture.root.appShellStore.recordConversationInteraction({
        kind: "project-session",
        sessionId: "beta",
      });
    });
    act(() => {
      void fixture.capture.capture();
    });
    await screen.findByRole("toolbar", { name: "Screen capture tools" });
    expect(fixture.overlayStore.numberAt(0)).toBe(2);
    await annotate();
    const menu = await openMenu(fixture);
    expect(menu.getByText("Batch destination: Session A")).toBeDefined();
    expect(menu.queryByText("Session B")).toBeNull();
    await fixture.user.click(menu.getByRole("button", { name: "Attach & finish" }));
    expect(await screen.findByText("The destination chat is no longer editable.")).toBeDefined();
    expect(fixture.overlayStore.drawings).toHaveLength(1);
    expect(draft("beta").attachments).toHaveLength(0);
    expect(draft("alpha").attachments).toHaveLength(1);
    await fixture.user.click(menu.getByRole("button", { name: "End batch without attaching" }));
    await waitFor(() => expect(fixture.capture.busy).toBe(false));
    act(() => {
      void fixture.capture.capture();
    });
    await screen.findByRole("toolbar", { name: "Screen capture tools" });
    expect(fixture.overlayStore.numberAt(0)).toBe(1);
    expect(fixture.overlayStore.destinationPicker?.destination?.sessionId).toBe("beta");
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("uses an available destination when the last interaction is stale", async () => {
    using fixture = renderCapture();
    act(() => {
      fixture.models.sessionCatalog.sessions.find((s) => s.sessionId === "alpha")!.resolved = true;
    });
    await begin(fixture);
    expect(fixture.startScreenCapture.mock.calls[0]![0].defaultDestination).toEqual({
      kind: "project-session",
      sessionId: "beta",
    });
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("preserves numbered annotations and the existing Send flow", async () => {
    using fixture = renderCapture(async (routing) => ({
      annotationColor: "pink",
      capture: {
        data: png,
        annotationText: "1. Arrow note\n   continued\n2. Freehand note",
        destination: routing.defaultDestination!,
      },
    }));
    await fixture.user.click(screen.getByRole("button", { name: "Capture screenshot" }));
    await screen.findByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ });
    const input = screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
    expect(input.value).toMatch(/Existing draft\n\n[a-z0-9]{3}\.png\n1\. Arrow note/);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(fixture.prompt).toHaveBeenCalledOnce());
    expect(fixture.prompt.mock.calls[0]![0].attachments).toEqual([
      expect.objectContaining({ kind: "image", data: png }),
    ]);
  });

  it.each(["project-session", "cake-chat"] as const)(
    "retries occupied attachment names in the %s destination and uses the chosen name in annotations",
    async (kind) => {
      const destination = {
        kind,
        sessionId: kind === "project-session" ? "alpha" : projectChatId,
      };
      using fixture = renderCapture(async () => ({
        annotationColor: "pink",
        capture: { data: png, annotationText: "1. New capture", destination },
      }));
      const draft =
        kind === "project-session"
          ? fixture.root.sessionRegistry.findSession("alpha")!.conversationSessionStore
              .composerStore.draftStore
          : fixture.root.cakeChatCollectionStore.registry.find(projectChatId)!
              .conversationSessionStore.composerStore.draftStore;
      const existing = [
        { kind: "image" as const, name: "k7m.png", mimeType: "image/png", data: "original" },
        { kind: "file" as const, name: "n8p.png", path: "/existing/n8p.png" },
      ];
      act(() => {
        draft.setText("Existing draft");
        draft.appendAttachments(existing);
      });
      const random = vi
        .spyOn(Math, "random")
        .mockReturnValueOnce((parseInt("k7m", 36) + 0.5) / 36 ** 3)
        .mockReturnValueOnce((parseInt("k7m", 36) + 0.5) / 36 ** 3)
        .mockReturnValueOnce((parseInt("n8p", 36) + 0.5) / 36 ** 3)
        .mockReturnValue(0);
      await act(() => fixture.capture.capture());
      expect(random).toHaveBeenCalledTimes(4);
      expect(draft.attachments).toEqual([
        ...existing,
        {
          kind: "image",
          name: "000.png",
          mimeType: "image/png",
          data: png,
          capture: { screenshot: "000.png", lastMark: 0 },
        },
      ]);
      expect(draft.text).toBe("Existing draft\n\n000.png\n1. New capture");
      expect(fixture.root.appShellStore.activeConversation).toEqual(destination);
    },
  );

  it.each([
    { random: 0, name: "000.png" },
    { random: 1 - Number.EPSILON, name: "zzz.png" },
  ])(
    "keeps exactly three alphanumeric characters at random boundary $name",
    async ({ random, name }) => {
      using fixture = renderCapture(async (routing) => ({
        annotationColor: "pink",
        capture: { data: png, annotationText: "", destination: routing.defaultDestination! },
      }));
      vi.spyOn(Math, "random").mockReturnValue(random);
      await act(() => fixture.capture.capture());
      const draft =
        fixture.root.sessionRegistry.findSession("alpha")!.conversationSessionStore.composerStore
          .draftStore;
      expect(draft.attachments).toEqual([
        {
          kind: "image",
          name,
          mimeType: "image/png",
          data: png,
          capture: { screenshot: name, lastMark: 0 },
        },
      ]);
      expect(draft.text).toBe("Existing draft");
    },
  );

  it("leaves the draft unchanged on cancellation and reports native failure with retry", async () => {
    const start = vi
      .fn<Client["electron"]["startScreenCapture"]>()
      .mockRejectedValueOnce(new Error("Allow screen recording"))
      .mockResolvedValueOnce({ annotationColor: "yellow" });
    using fixture = renderCapture(start);
    await fixture.user.click(screen.getByRole("button", { name: "Capture screenshot" }));
    expect(await screen.findByText("Allow screen recording")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Capture screenshot" }));
    await fixture.user.click(screen.getByRole("button", { name: "Back to chat" }));
    expectExistingDraft();
  });

  it("configures image size, independent shortcuts and display placement from Settings", async () => {
    using fixture = renderCapture();
    const defaults = {
      shortcut: "Mod+Shift+8",
      talkAndDrawShortcut: "Mod+Shift+9",
      autoPlaceTalkAndDraw: true,
      maxDimension: 1024,
    };
    const configured = (settings: typeof defaults) =>
      waitFor(() =>
        expect(fixture.configureScreenCapture).toHaveBeenLastCalledWith(
          settings,
          expect.anything(),
        ),
      );
    const screenshot = within(document.getElementById("setting-screenshot-shortcut")!);
    const talk = within(document.getElementById("setting-talk-and-draw-shortcut")!);
    await fixture.user.selectOptions(screen.getByLabelText("Maximum image dimension"), "1024");
    await configured(defaults);
    await fixture.user.click(screenshot.getByRole("button", { name: "Clear" }));
    await configured({ ...defaults, shortcut: "" });
    await fixture.user.click(screenshot.getByRole("button", { name: "Reset" }));
    await configured(defaults);
    expect(screen.getByRole("button", { name: "Screen capture shortcut" }).textContent).toBe(
      formatHotkey("Mod+Shift+8"),
    );
    await fixture.user.click(talk.getByRole("button", { name: "Clear" }));
    await configured({ ...defaults, talkAndDrawShortcut: "" });
    await fixture.user.click(talk.getByRole("button", { name: "Reset" }));
    await fixture.user.click(
      screen.getByRole("switch", { name: "Open Talk & Draw on another display" }),
    );
    await configured({ ...defaults, autoPlaceTalkAndDraw: false });
  });

  it("restores both shortcuts after a conflicting assignment", async () => {
    using fixture = renderCapture();
    const capture = fixture.capture;
    await act(async () => {
      capture.setRecordingShortcut(true);
      await capture.setShortcut(capture.shortcut, "talkAndDrawShortcut");
    });
    expect(screen.getByText(/need different shortcuts/)).toBeDefined();
    expect(
      fixture.configureScreenCapture.mock.calls.map(([settings]) => [
        settings.shortcut,
        settings.talkAndDrawShortcut,
      ]),
    ).toEqual([
      ["", ""],
      ["Mod+Shift+8", "Mod+Shift+9"],
    ]);
    fixture.configureScreenCapture.mockRejectedValueOnce(new Error("Unavailable"));
    await act(async () => capture.setShortcut("Mod+Shift+7", "talkAndDrawShortcut"));
    expect(capture.talkAndDrawShortcut).toBe("Mod+Shift+9");
    expect(fixture.configureScreenCapture.mock.lastCall?.[0].talkAndDrawShortcut).toBe(
      "Mod+Shift+9",
    );
  });
});
