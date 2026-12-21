import type { AutomationSessionsStore } from "../stores/AutomationSessionsStore";
import type { AppControlHost } from "./app-control-data";
import { inspectWorkspaceView } from "./workspace-view-projection";
import { invokeAgentSettings } from "./AgentSettingsControl";
import type { Client } from "../client/Client";
import type { AppShellStore } from "../stores/AppShellStore";
import type { ApplicationControlStore } from "../stores/ApplicationControlStore";
import type { CakeChatCollectionStore } from "../stores/CakeChatCollectionStore";
import type { NotificationStore } from "../stores/NotificationStore";
import type { ProjectCatalogStore } from "../stores/ProjectCatalogStore";
import type { ProjectWorkbenchStore } from "../stores/ProjectWorkbenchStore";
import type { ProjectRemovalStore } from "../stores/ProjectRemovalStore";
import type { SessionManagementStore } from "../stores/SessionManagementStore";
import type { ProjectSessionCreationStore } from "../stores/ProjectSessionCreationStore";
import type { ProjectSessionAttachStore } from "../stores/ProjectSessionAttachStore";
import type { SessionCatalogStore } from "../stores/SessionCatalogStore";
import type { SessionLayoutStore } from "../stores/SessionLayoutStore";
import type { WorkspaceNavigatorStore } from "../stores/WorkspaceNavigatorStore";
import type { ConversationNavigationEntry } from "../lib/conversation-navigation-tree";
import type { SessionRegistryStore } from "../stores/SessionRegistryStore";
import type { SettingsStore } from "../stores/SettingsStore";
import type { ToastStore } from "../stores/ToastStore";
import type { SessionMetadataStore } from "../stores/SessionMetadataStore";
import type { SessionRetirementStore } from "../stores/SessionRetirementStore";
import type { NavigationStore } from "../stores/NavigationStore";

export interface RootApplicationControlCapabilities {
  client: Client;
  signal: AbortSignal;
  flushWindowState(): Promise<void>;
  appShellStore: AppShellStore;
  automationSessionsStore: AutomationSessionsStore;
  applicationControlStore(): ApplicationControlStore;
  cakeChatCollectionStore: CakeChatCollectionStore;
  notificationStore: NotificationStore;
  projectCatalogStore: ProjectCatalogStore;
  projectWorkbenchStore: ProjectWorkbenchStore;
  projectRemovalStore: ProjectRemovalStore;
  sessionManagementStore: SessionManagementStore;
  projectSessionCreationStore: ProjectSessionCreationStore;
  projectSessionAttachStore: ProjectSessionAttachStore;
  sessionCatalogStore: SessionCatalogStore;
  sessionLayoutStore: SessionLayoutStore;
  workspaceNavigatorStore: WorkspaceNavigatorStore;
  focusedNavigationNode(): ConversationNavigationEntry | undefined;
  sessionRegistry: SessionRegistryStore;
  settingsStore: SettingsStore;
  sessionMetadataStore: SessionMetadataStore;
  toastStore: ToastStore;
  requireProjectSessionWorkingDirectory(sessionId: string): string;
  prepareSessionChat(sessionId: string): Promise<void>;
  openReview: AppControlHost["sessions"]["openReview"];
  navigationStore: NavigationStore;
  sessionRetirementStore: SessionRetirementStore;
}

/** Adapts focused renderer owners to the application-control protocol host. */
export function createRootApplicationControlHost(
  capabilities: RootApplicationControlCapabilities,
): AppControlHost {
  const selectionStore = (sessionId: string) => {
    const session =
      capabilities.sessionRegistry.findSession(sessionId) ??
      capabilities.cakeChatCollectionStore.registry.find(sessionId);
    if (!session)
      throw new Error("The owning session's selection Store is unavailable in this renderer");
    return session.editorSelectionsStore;
  };
  return {
    state: {
      userSelection: () => window.getSelection()?.toString().slice(0, 48_000) || null,
      workspaceView: () => inspectWorkspaceView(capabilities),
      currentSelection: () => {
        const selection = capabilities.appShellStore.selection;
        if (selection.kind === "automations") return { kind: "automations" as const };
        if (selection.kind === "automation-session") {
          const session = capabilities.automationSessionsStore.selectedSession;
          if (session)
            return {
              kind: "automation-session" as const,
              sessionId: session.sessionId,
              title: session.displayTitle,
              workingDirectory: session.identity.workingDirectory,
            };
        }
        if (selection.kind === "project-session") {
          if (
            capabilities.sessionRegistry.pendingSessions.isTemporary(selection.sessionId) &&
            !capabilities.sessionRegistry.pendingSessions.isDraft(selection.sessionId)
          )
            return { kind: "new-project-chat" as const };
          const summary = capabilities.sessionCatalogStore.find(selection.sessionId);
          const workspacePath =
            capabilities.sessionMetadataStore.workingDirectory(selection.sessionId) ?? "";
          return {
            kind: "project-session" as const,
            sessionId: selection.sessionId,
            title: summary?.title ?? "New chat",
            workspacePath,
            workspaceName:
              summary?.projectName ?? capabilities.projectCatalogStore.nameForPath(workspacePath),
          };
        }
        if (selection.kind === "cake-chat") {
          if (
            !selection.sessionId ||
            (capabilities.cakeChatCollectionStore.pendingSessions.isPending(selection.sessionId) &&
              !capabilities.cakeChatCollectionStore.pendingSessions.conversation(
                selection.sessionId,
              )?.isDraft)
          )
            return { kind: "new-cake-chat" as const };
          return {
            kind: "cake-chat" as const,
            sessionId: selection.sessionId,
            title:
              capabilities.cakeChatCollectionStore.summaries.find(
                (session) => session.sessionId === selection.sessionId,
              )?.title ?? "Cake Chat",
          };
        }
        if (selection.kind === "settings")
          return { kind: "settings" as const, page: capabilities.settingsStore.activePage };
        return { kind: "workbench" as const };
      },
      focusedConversation: () => {
        const node = capabilities.focusedNavigationNode();
        const focused: ReturnType<NonNullable<AppControlHost["state"]["focusedConversation"]>> = {
          workspace: capabilities.appShellStore.workspace,
          sessionId: capabilities.appShellStore.activeConversation?.sessionId,
          workspaceAccessory: {
            visible: capabilities.workspaceNavigatorStore.visible,
            mode: capabilities.workspaceNavigatorStore.mode,
          },
        };
        if (node) focused.target = { ...node.target, key: node.key, title: node.title };
        return focused;
      },
      projects: () => capabilities.projectCatalogStore.projects,
      sessions: () => capabilities.sessionCatalogStore.sessions,
      cakeChatSessions: () => capabilities.cakeChatCollectionStore.summaries,
      automationSessions: () => {
        const catalog = capabilities.automationSessionsStore.catalog;
        const identities = new Map(
          capabilities.automationSessionsStore.identities.map((identity) => [
            identity.sessionId,
            identity,
          ]),
        );
        for (const summary of catalog.unresolvedSessions)
          if (summary.identity) identities.set(summary.sessionId, summary.identity);
        return [...identities.values()].map((identity) => ({
          identity,
          title:
            capabilities.automationSessionsStore.sessions.find(
              (session) => session.sessionId === identity.sessionId,
            )?.displayTitle ?? "Automation run",
        }));
      },
      sessionActivity: (sessionId) => capabilities.sessionMetadataStore.sessionActivity(sessionId),
      managedWorktree: (workingDirectory) =>
        capabilities.sessionCatalogStore.managedWorktree(workingDirectory),
      globalSessionLabels: () => capabilities.settingsStore.globalLabels.labels,
    },
    agentSettings: {
      invoke: async (invocation, source) => {
        const result = await invokeAgentSettings(
          {
            client: capabilities.client,
            settings: capabilities.settingsStore,
            showSettings: () => capabilities.navigationStore.showSettings(),
            signal: capabilities.signal,
            workingDirectory: (sessionId) =>
              capabilities.sessionMetadataStore.workingDirectory(sessionId),
            projectSession: (sessionId) => capabilities.sessionRegistry.findSession(sessionId),
          },
          invocation,
          source,
        );
        await capabilities.flushWindowState();
        return result;
      },
    },
    themes: {
      list: () => capabilities.settingsStore.appearance.listSavedThemes(),
      read: (choice) => capabilities.settingsStore.appearance.readSavedTheme(choice),
      add: async (input) => {
        const view = capabilities.settingsStore.appearance.addTheme(input);
        await capabilities.flushWindowState();
        return view;
      },
      apply: async (input) => {
        const view = capabilities.settingsStore.appearance.applySavedTheme(input);
        await capabilities.flushWindowState();
        return view;
      },
    },
    settings: {
      get: (section) => capabilities.settingsStore.settingsSection(section),
      update: async (input) => {
        const view = capabilities.settingsStore.updateSettings(input);
        await capabilities.flushWindowState();
        return view;
      },
    },
    vscode: {
      enter: async (source) => {
        if (source.kind !== "cake-chat")
          return capabilities.projectWorkbenchStore.showSessionEditor(source.sessionId);
        const session = capabilities.cakeChatCollectionStore.registry.find(source.sessionId);
        if (!session || !source.projectPath)
          throw new Error("Cake could not open VS Code for that Project Chat");
        if (capabilities.appShellStore.activeConversation?.sessionId === source.sessionId)
          await capabilities.projectWorkbenchStore.presentationStore.openIde();
        else {
          session.showWorkspaceChatSidebar();
          session.showPresentation("vscode");
        }
      },
      open: (source, location) => {
        if (!source.workingDirectory) throw new Error("VS Code requires a Working Directory");
        return selectionStore(source.sessionId).navigateFile(location, source.workingDirectory);
      },
      writeSelections: (source, locations, replace) => {
        const store = selectionStore(source.sessionId);
        const session =
          capabilities.sessionRegistry.findSession(source.sessionId) ??
          capabilities.cakeChatCollectionStore.registry.find(source.sessionId)!;
        if (
          session.presentationMode !== "vscode" ||
          capabilities.appShellStore.activeConversation?.sessionId !== source.sessionId
        )
          throw new Error(
            "VSCODE_MODE_REQUIRED: Select the calling session and call vscode.enter before selecting code.",
          );
        return store.write(locations, replace);
      },
      listSelections: (source) => selectionStore(source.sessionId).list(),
      removeSelection: (source, id) => selectionStore(source.sessionId).remove(id),
      clearSelections: (source) => selectionStore(source.sessionId).clear(),
      performEditorAction: (source, action) =>
        capabilities.client.vscode.performEditorAction(
          source.workingDirectory ??
            capabilities.requireProjectSessionWorkingDirectory(source.sessionId),
          action,
          { signal: capabilities.signal },
        ),
    },
    projects: {
      remove: (path, deleteSessions) =>
        capabilities
          .applicationControlStore()
          .runOperation(() => capabilities.projectRemovalStore.remove(path, deleteSessions)),
    },
    worktrees: {
      merge: async ({ sessionId, workingDirectory }) => {
        const operationId = crypto.randomUUID();
        await capabilities.client.managedWorktrees.startLanding(
          {
            operationId,
            workspacePath: workingDirectory,
            sessionId,
            strategy: "preserve",
            allowDirtyTarget: false,
            commitBeforeLanding: true,
            resolveAfterLanding: false,
          },
          { signal: capabilities.signal },
        );
        return operationId;
      },
      discard: async ({ workingDirectory, keepBranch }) => {
        await capabilities.client.managedWorktrees.discard(
          {
            operationId: crypto.randomUUID(),
            workspacePath: workingDirectory,
            keepBranch,
          },
          { signal: capabilities.signal },
        );
      },
    },
    sessions: {
      lookup: (sessionId) => capabilities.sessionCatalogStore.lookup(sessionId),
      lookupChat: (sessionId) => capabilities.cakeChatCollectionStore.lookup(sessionId),
      navigationEnabled: () => capabilities.settingsStore.agentNavigation.enabled,
      open: (sessionId, messageId) =>
        capabilities.navigationStore.openSession(sessionId, messageId),
      openReview: capabilities.openReview,
      create: (input) => capabilities.projectSessionCreationStore.createPromptedSession(input),
      attach: (input) => capabilities.projectSessionAttachStore.attach(input),
      createDraft: (input) => capabilities.projectSessionCreationStore.createDraftSession(input),
      query: (sessionId, query) =>
        capabilities.client.sessionChats.inspect(
          { sessionId, ...query },
          { signal: capabilities.signal },
        ),
      queueCommand: (sessionId, command) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.queueCommand(
            { sessionId, command },
            { signal: capabilities.signal },
          );
        }),
      reorderQueuedMessage: (sessionId, itemId, position) =>
        capabilities.client.sessionChats.reorderQueuedMessage(
          { sessionId, itemId, position },
          { signal: capabilities.signal },
        ),
      listPendingMessages: async (sessionId) => {
        await capabilities.prepareSessionChat(sessionId);
        return capabilities.client.sessionChats.listQueuedMessages(
          { sessionId },
          { signal: capabilities.signal },
        );
      },
      dequeuePendingMessages: (sessionId) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.clearQueue(
            { sessionId },
            { signal: capabilities.signal },
          );
        }),
      updateQueuedMessage: (sessionId, partId, text) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.updateQueuedMessage(
            { sessionId, partId, text },
            { signal: capabilities.signal },
          );
        }),
      removeQueuedMessage: (sessionId, partId) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.removeQueuedMessage(
            { sessionId, partId },
            { signal: capabilities.signal },
          );
        }),
      steerQueuedMessage: (sessionId, partId) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.steerQueuedMessage(
            { sessionId, partId },
            { signal: capabilities.signal },
          );
        }),
      sendQueuedMessageNow: (sessionId, partId) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.sendQueuedMessageNow(
            { sessionId, partId },
            { signal: capabilities.signal },
          );
        }),
      abort: (sessionId, stop) =>
        capabilities.applicationControlStore().runOperation(async () => {
          await capabilities.prepareSessionChat(sessionId);
          return capabilities.client.sessionChats.abort(
            { sessionId, stop },
            { signal: capabilities.signal },
          );
        }),
      rename: (sessionId, title) =>
        capabilities.sessionManagementStore.renameSession(sessionId, title),
      setProjectSessionsResolved: (sessionIds, resolved, onFailure) =>
        capabilities.sessionRetirementStore.setProjectSessionsResolved(
          sessionIds,
          resolved,
          "agent",
          onFailure,
        ),
    },
    presentation: {
      goUpOneLevel: () => capabilities.navigationStore.goUpOneLevel(),
      workspace: (input) => {
        const workspace = capabilities.workspaceNavigatorStore;
        if (input.mode) workspace.show(input.mode);
        if (input.visible === false) workspace.close();
        else if (input.visible === true) workspace.show(input.mode ?? workspace.mode);
        return { visible: workspace.visible, mode: workspace.mode };
      },
      showNotification: (input) => capabilities.notificationStore.enqueue(input),
      showAgentAction: ({ source, message, targetSessionId, targetKind, coalesceKey }) => {
        const action =
          targetSessionId && targetKind
            ? {
                label: "View",
                run: async () => {
                  if (targetKind === "cake-chat")
                    await capabilities.navigationStore.openCakeChat(targetSessionId);
                  else await capabilities.navigationStore.openSession(targetSessionId);
                },
              }
            : undefined;
        capabilities.toastStore.show({
          title: `Agent action · ${source.title}`,
          message,
          action,
          coalesceKey: `agent:${source.sessionId}:${coalesceKey}`,
        });
      },
    },
  };
}
