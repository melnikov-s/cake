import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot, toSnapshot } from "r-state-tree";
import type { CakeChatSummary } from "../../../src/contracts/cake-chats/cake-chat-data";
import { StoreProvider } from "r-state-tree/react";
import type { ProjectRecord } from "../../../src/contracts/application/application-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { WorktreeLandingOperation } from "../../../src/contracts/worktrees/worktree-landing-data";
import type {
  ConversationEvent,
  ConversationSnapshot,
} from "../../../src/contracts/conversations/conversation-data";
import type { InterviewRecord } from "../../../src/contracts/interviews/interview";
import { App } from "../../../src/renderer/components/app";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import {
  createRendererStoreFixture,
  type RendererStoreFixtureOptions,
} from "./renderer-store-fixture";
import { sessionSummary, type SessionSummaryFixture } from "./fixtures/catalog-fixtures";

export function sidebarSummary(
  sessionId: string,
  day = 1,
  extra: Partial<SessionSummaryFixture> = {},
) {
  return sessionSummary({
    sessionId,
    // Search never shows an ID as if it were a title.
    title: `${sessionId} session`,
    projectPath: "/cake",
    createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    modifiedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    ...extra,
  });
}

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

export function renderSidebarNavigation(
  options: RendererStoreFixtureOptions & {
    loadedIds?: readonly string[];
    worktrees?: readonly WorktreeRecord[];
  },
) {
  const fixture = createRendererStoreFixture({
    ...options,
    client: {
      ...options.client,
      projectSessions: { open: async () => undefined, ...options.client?.projectSessions },
      vscode: {
        open: async () => undefined,
        updateBounds: async () => undefined,
        updateAnnotations: async () => undefined,
        updateSelectionHighlights: async () => undefined,
        setTheme: async () => undefined,
        ...options.client?.vscode,
      },
    },
  });
  void fixture.root.sessionRegistry.pendingSessions.refreshSavedDrafts();
  applySnapshot(fixture.models.worktrees, { worktrees: [...(options.worktrees ?? [])] });
  let revision = 1;
  for (const sessionId of options.loadedIds ?? []) {
    const summary = options.sessions!.find((session) => session.sessionId === sessionId)!;
    fixture.root.sessionRegistry.load(sessionId, summary.workingDirectory);
    applyConversationUpdate(
      fixture.models.projectConversation(sessionId, summary.workingDirectory),
      {
        _tag: "Snapshot",
        revision: 1,
        snapshot: snapshot(sessionId),
      },
    );
  }
  const view = render(
    <StoreProvider store={fixture.root}>
      <App />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  return {
    user,
    root: fixture.root,
    models: fixture.models,
    client: fixture.client,
    async selectSession(sessionId: string) {
      await user.click(screen.getByRole("button", { name: "Search sessions" }));
      const dialog = within(screen.getByRole("dialog", { name: "Search sessions" }));
      const session = fixture.root.sessionCatalogStore.find(sessionId);
      if (!session) throw new Error(`Missing session fixture ${sessionId}`);
      const includeResolved = dialog.getByRole("switch", { name: "Include resolved" });
      if (session.resolved && includeResolved.getAttribute("aria-checked") !== "true")
        await user.click(includeResolved);
      await user.type(dialog.getByRole("combobox"), session.title);
      await user.click(await dialog.findByRole("option", { name: new RegExp(session.title) }));
    },
    async showSessions(archiveProject?: string) {
      const reopen = screen.queryByRole("button", { name: "Open Workspace" });
      if (reopen) await user.click(reopen);
      const workspace = within(screen.getByRole("complementary", { name: "Workspace" }));
      await user.click(workspace.getByRole("button", { name: /^(?:Project|All) Sessions/ }));
      if (archiveProject) {
        const project = within(
          workspace.getByRole("region", {
            name: fixture.root.projectCatalogStore.nameForPath(archiveProject),
          }),
        );
        const toggle = project.getByRole("button", { name: "Resolved sessions" });
        if (toggle.getAttribute("aria-expanded") !== "true") await user.click(toggle);
      }
    },
    snapshot: () => toSnapshot(fixture.root),
    async publishProjectChats(sessions: readonly CakeChatSummary[]) {
      await act(async () =>
        applySnapshot(fixture.models.cakeChatCatalog, {
          loaded: true,
          sessions: [...sessions],
          resolvedHasMore: false,
        }),
      );
    },
    async publishProjectChatStreaming(sessionId: string, streaming: boolean) {
      await act(async () =>
        applyConversationUpdate(fixture.models.cakeChatConversation(sessionId), {
          _tag: "Event",
          revision: ++revision,
          event: { _tag: "StreamingChanged", sessionId, streaming },
        }),
      );
    },
    async openSessionLink(sessionId: string) {
      // Main delivers cake://session links and notification clicks as this navigation request.
      await act(async () => fixture.root.navigationStore.openSessionLink(sessionId));
    },
    hostToggleSidebar() {
      // VS Code owns this toolbar control. Deliver its documented host event;
      // this is not proof of Electron/native-toolbar event delivery.
      act(() =>
        fixture.root.projectWorkbenchStore.receive({
          type: "embedded-editor-toggle-sidebar",
          workspacePath: "/cake",
        }),
      );
    },
    async publishStreaming(sessionIds: readonly string[], streaming: boolean) {
      await act(async () => {
        for (const sessionId of sessionIds) {
          const summary = options.sessions!.find((session) => session.sessionId === sessionId)!;
          applyConversationUpdate(
            fixture.models.projectConversation(sessionId, summary.workingDirectory),
            {
              _tag: "Event",
              revision: ++revision,
              event: { _tag: "StreamingChanged", sessionId, streaming },
            },
          );
        }
      });
    },
    async publishInterview(record: InterviewRecord) {
      await act(async () =>
        fixture.root.sessionRegistry.findSession(record.sessionId)!.receive({
          type: "interview-requested",
          operationId: "interview-operation",
          interviewRequestId: "request",
          record,
        }),
      );
    },
    async publishEvent(event: Exclude<ConversationEvent, { _tag: "SnapshotUpdated" }>) {
      const summary = options.sessions!.find((session) => session.sessionId === event.sessionId)!;
      await act(async () =>
        applyConversationUpdate(
          fixture.models.projectConversation(event.sessionId, summary.workingDirectory),
          { _tag: "Event", revision: ++revision, event },
        ),
      );
    },
    async publishProjects(projects: readonly ProjectRecord[]) {
      await act(async () => applySnapshot(fixture.models.projects, { projects: [...projects] }));
    },
    async publishConversation(sessionId: string, changes: Partial<ConversationSnapshot>) {
      const summary = options.sessions!.find((session) => session.sessionId === sessionId)!;
      await act(async () =>
        applyConversationUpdate(
          fixture.models.projectConversation(sessionId, summary.workingDirectory),
          {
            _tag: "Snapshot",
            revision: ++revision,
            snapshot: { ...snapshot(sessionId), ...changes },
          },
        ),
      );
    },
    async publishSessions(sessions: readonly SessionSummaryFixture[]) {
      await act(async () =>
        applySnapshot(fixture.models.sessionCatalog, {
          sessions: [...sessions],
          resolvedHasMoreByProject: {},
        }),
      );
    },
    async publishWorktrees(worktrees: readonly WorktreeRecord[]) {
      await act(async () => applySnapshot(fixture.models.worktrees, { worktrees: [...worktrees] }));
    },
    async publishWorktreeOperations(operations: readonly WorktreeLandingOperation[]) {
      await act(async () =>
        applySnapshot(fixture.models.worktreeOperations, { operations: [...operations] }),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
