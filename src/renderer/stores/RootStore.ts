import { speechEndPausedMessage } from "../../contracts/dictation/speech-end";
import { ActivityHistoryStore } from "./ActivityHistoryStore";
import { SourceUpdateStore } from "./SourceUpdateStore";
import { AutoMergeStore } from "./AutoMergeStore";
import { CakeChatSessionStore } from "./CakeChatSessionStore";
import { MergeQueueStore } from "./MergeQueueStore";
import { DraftMoveStore } from "./DraftMoveStore";
import { DraftMoveContext } from "./context/DraftMoveContext";
import { AutomationsStore } from "./AutomationsStore";
import type { BrowserHistoryControls } from "./BrowserHistoryStore";
import { AutomationSessionsStore } from "./AutomationSessionsStore";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { contextProjectPath } from "../../contracts/automations/automation-data";
import { browserSpeechCapture } from "../dictation/browser-speech-capture";
import { desktopSpeechCapture } from "../dictation/desktop-speech-capture";
import { opusRecorder, type OpusRecorder } from "../dictation/opus-recorder";
import type { SpeechCaptureSource } from "../dictation/speech-capture-source";
import { RecordedDictationStore } from "./RecordedDictationStore";
import { RemoteVoiceStore } from "./RemoteVoiceStore";
import { VoicePresenceStore } from "./VoicePresenceStore";
import { desktopHearing } from "../speech/hearing";
import {
  defaultSpeechInputPreferences,
  speechRecognitionSettings,
} from "../../utils/speech-input-settings";
import { voiceDevice } from "../lib/voice-device";
import { DictationStore } from "./DictationStore";
import { SessionReferenceContext } from "./context/SessionReferenceContext";
import { ScreenCaptureAttachmentStore } from "./ScreenCaptureAttachmentStore";
import { microphone, type Microphone } from "../dictation/microphone";
import { PromptPostProcessingContext } from "./context/PromptPostProcessingContext";
import { SentMessageContext } from "./context/SentMessageContext";
import { DictationContext } from "./context/DictationContext";
import { createSpeechPlayback, type SpeechPlayback } from "../speech/playback";
import { ConversationModeStore, ConversationModeContext } from "./ConversationModeStore";
import { SpeechInputSettingsStore } from "./SpeechInputSettingsStore";
import { SpeechSettingsStore } from "./SpeechSettingsStore";
import type { DesktopConnectionStore } from "./DesktopConnectionStore";
import { Store, child, computed, createStore, untracked } from "r-state-tree";
import { CakeChatOverlayStore } from "./CakeChatOverlayStore";
import { createApplicationCommandRegistry } from "../commands/application-commands";
import { NavigationStore } from "./NavigationStore";
import type { Client } from "../client/Client";
import { ClientContext } from "./context/ClientContext";
import {
  TranscriptAttachmentImageCache,
  TranscriptAttachmentImageCacheContext,
} from "./TranscriptAttachmentImageCache";
import {
  ChatPresentationContext,
  type ChatPresentationPreferences,
} from "./context/ChatPresentationContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";
import { SessionRegistryContext } from "./context/SessionRegistryContext";
import { ToastContext } from "./context/ToastContext";
import { ProjectIdentityContext } from "./context/ProjectIdentityContext";
import { BrowserPreferencesContext } from "./context/BrowserPreferencesContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { ProjectRailStore } from "./ProjectRailStore";
import { RecentNavigationStore } from "./RecentNavigationStore";
import { ProjectRailInsetContext } from "./context/ProjectRailInsetContext";
import { NativeViewTopInsetContext } from "./context/NativeViewTopInsetContext";
import { HostConnectionContext, type HostConnection } from "./context/HostConnectionContext";
import { ActiveProjectSessionContext } from "./context/ActiveProjectSessionContext";
import { SessionRegistryStore } from "./SessionRegistryStore";
import { ProjectWorkbenchStore } from "./ProjectWorkbenchStore";
import { SessionManagementStore } from "./SessionManagementStore";
import { ProjectSessionCreationStore } from "./ProjectSessionCreationStore";
import { SessionManagementContext } from "./context/SessionManagementContext";
import { ProjectPendingSessionsContext } from "./context/ProjectPendingSessionsContext";
import { ProjectSessionCreationContext } from "./context/ProjectSessionCreationContext";
import { SessionRetirementContext } from "./context/SessionRetirementContext";
import { ProjectSessionNavigationContext } from "./context/ProjectSessionNavigationContext";
import { SessionPresentationContext } from "./context/SessionPresentationContext";
import { CommandPaneContext } from "./context/CommandPaneContext";
import { SessionContinuationContext } from "./context/SessionContinuationContext";
import { ProjectOpenContext } from "./context/ProjectOpenContext";
import { SidebarStore } from "./SidebarStore";
import { WorkspaceNavigatorStore } from "./WorkspaceNavigatorStore";
import { ConversationNavigatorStore } from "./ConversationNavigatorStore";
import { DiscussionNavigationStore } from "./DiscussionNavigationStore";
import { SubagentTranscriptDemandStore } from "./SubagentTranscriptDemandStore";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import { SessionMetadataStore } from "./SessionMetadataStore";
import { ConversationActivityStore } from "./ConversationActivityStore";
import { ReviewsStore } from "./ReviewsStore";
import { SemanticReviewStore } from "./SemanticReviewStore";
import { SettingsStore } from "./SettingsStore";
import { ExtensionUiStore } from "./ExtensionUiStore";
import { FullscreenSurfaceStore } from "./FullscreenSurfaceStore";
import { ArtifactPresentationStore } from "./ArtifactPresentationStore";
import { ArtifactViewingStore } from "./ArtifactViewingStore";
import { ArtifactPresentationContext } from "./context/ArtifactPresentationContext";
import type { AgentControlSource } from "../app-control/app-control-data";
import { createRootApplicationControlHost } from "../app-control/RootApplicationControlHost";
import { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import { AppShellStore } from "./AppShellStore";
import { InlineWidgetStore } from "./InlineWidgetStore";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { MAX_WIDGET_DIAGNOSTIC } from "../../contracts/widgets/widget-errors";
import { WidgetComposerStore } from "./WidgetComposerStore";
import { InlineArtifactPreviewStore } from "./InlineArtifactPreviewStore";
import { WidgetAttachmentStore } from "./WidgetAttachmentStore";
import { SessionCatalogStore } from "./SessionCatalogStore";
import { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import { ApplicationControlStore } from "./ApplicationControlStore";
import { ProjectCatalogStore } from "./ProjectCatalogStore";
import { ProjectSettingsStore } from "./ProjectSettingsStore";
import { NotificationStore } from "./NotificationStore";
import { ToastStore } from "./ToastStore";
import { TerminalStore, type TerminalTarget } from "./TerminalStore";
import { WorkingDirectoryRetirementStore } from "./WorkingDirectoryRetirementStore";
import { SessionLayoutStore } from "./SessionLayoutStore";
import { resolveDraftUpdate } from "../../utils/resolve-draft-update";
import type { RootProjection } from "../models/RootProjection";
import { formatHotkey } from "../lib/hotkeys";
import { showsShortcuts } from "../lib/shortcut-hints";
import { UiHintModeStore } from "./UiHintModeStore";
import { TriggerPlansStore } from "./TriggerPlansStore";
import { PlanUsageStore } from "./PlanUsageStore";
import { WidgetDirectoryStore } from "./WidgetDirectoryStore";
import { ArtifactLibraryStore } from "./ArtifactLibraryStore";
import { ArtifactMenuStore } from "./ArtifactMenuStore";
import { ArtifactReferencePreviewStore } from "./ArtifactReferencePreviewStore";
import { ProjectSessionPlacementStore } from "./ProjectSessionPlacementStore";
import { SessionRetirementStore } from "./SessionRetirementStore";
import { ProjectRemovalStore } from "./ProjectRemovalStore";
import { NewSessionStore } from "./NewSessionStore";
import { ProjectSessionAttachStore } from "./ProjectSessionAttachStore";
import { ModelCatalogStore } from "./ModelCatalogStore";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { UtilityModelContext } from "./context/UtilityModelContext";
import { PresetDefaultsContext } from "./context/PresetDefaultsContext";
import { ArtifactNavigationContext } from "./context/ArtifactNavigationContext";
import {
  formatArtifactRef,
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
  type ArtifactLineageId,
} from "../../contracts/artifacts/artifact-lineage";
import { WidgetViewsStore } from "./WidgetViewsStore";
import type { WidgetViewChat } from "./WidgetViewStore";
import type {
  ArtifactWindowState,
  ArtifactWindowTarget,
} from "../../contracts/artifacts/artifact-window";
import type { ArtifactNavigationContext as NavigationContext } from "../../contracts/artifacts/artifact-navigation-context";

export class RootStore extends Store<{
  client: Client;
  desktopConnection?: DesktopConnectionStore;
  projection: RootProjection;
  flushWindowState(): Promise<void>;
  connection?: HostConnection;
  browserHost: boolean;
  /** Whether this window can show VS Code. A browser can't without an address for it. */
  editorAvailable: boolean;
  browserHistory?: BrowserHistoryControls;
  /** This page shows one artifact and nothing else, so it must not open a chat. */
  artifactPage?: ArtifactWindowTarget;
  microphone?: Microphone;
  opusRecorder?: OpusRecorder;
  speechPlayback?: SpeechPlayback;
}> {
  // Typed Context.consume(), not dynamic symbol lookup, owns each provider's value contract.
  [key: symbol]: () => void;
  private readonly defaultSpeechPlayback = createSpeechPlayback();
  private readonly transcriptImageCache = new TranscriptAttachmentImageCache();
  /** Window-lifetime identity; backend reports also attach their actual RPC connection. */
  private readonly navigationWindowId = crypto.randomUUID();
  readonly commands = createApplicationCommandRegistry({
    shell: () => this.appShellStore,
    metadata: () => this.sessionMetadataStore,
    workbench: () => this.projectWorkbenchStore,
    cakeChat: () => this.cakeChatCollectionStore,
    navigation: () => this.navigationStore,
    newSession: () => this.newSessionStore,
    workspaceNavigator: () => this.workspaceNavigatorStore,
    terminal: () => this.terminalStore,
    hints: () => this.uiHintModeStore,
    dictation: () => this.dictationStore,
  });

  @child
  get activityHistoryStore(): ActivityHistoryStore {
    return createStore(ActivityHistoryStore, { client: this.client.application });
  }

  @child
  get triggerPlansStore(): TriggerPlansStore {
    return createStore(TriggerPlansStore);
  }

  @child
  get planUsageStore(): PlanUsageStore {
    return createStore(PlanUsageStore, {
      client: this.client.planUsage,
      tokenUsage: this.client.tokenUsage,
    });
  }

  @child
  get sourceUpdateStore(): SourceUpdateStore {
    return createStore(SourceUpdateStore, {
      client: this.client.application,
      toasts: this.toastStore,
    });
  }

  @child
  get navigationStore(): NavigationStore {
    return createStore(NavigationStore, {
      shell: this.appShellStore,
      layout: this.sessionLayoutStore,
      registry: this.sessionRegistry,
      catalog: this.sessionCatalogStore,
      metadata: () => this.sessionMetadataStore,
      sidebar: () => this.sidebarStore,
      discussionNavigation: () => this.discussionNavigationStore,
      activeSecondaryTarget: () =>
        this.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget,
      cakeChat: () => this.cakeChatCollectionStore,
      newSession: () => this.newSessionStore,
      settings: () => this.settingsStore,
      artifacts: () => this.artifactLibraryStore,
      artifactMenu: () => this.artifactMenuStore,
      automationSessions: () => this.automationSessionsStore,
      automations: () => this.automationsStore,
      defaultAutomationConfiguration: () => this.settingsStore.modelPresets.piDefaultConfiguration,
      browserHistory: this.props.browserHistory,
    });
  }
  @child
  get screenCaptureStore(): ScreenCaptureAttachmentStore {
    return createStore(ScreenCaptureAttachmentStore, {
      client: this.client.electron,
      shell: this.appShellStore,
      projects: this.projectCatalogStore,
      sidebar: () => this.sidebarStore,
      metadata: () => this.sessionMetadataStore,
      catalog: this.sessionCatalogStore,
      registry: this.sessionRegistry,
      settings: () => this.settingsStore.appearance,
      dictation: () => this.dictationStore,
      cakeChat: () => this.cakeChatCollectionStore,
      cakeChatCatalog: this.cakeChatCatalogModel,
      navigation: () => this.navigationStore,
      fullscreen: () => this.fullscreenSurfaceStore,
      capturedArtifact: () => {
        const sessionId = this.appShellStore.activeConversation?.sessionId;
        return sessionId ? this.artifactPresentationStore.capture(sessionId) : null;
      },
    });
  }

  [DraftMoveContext.provide]() {
    return this.draftMoveStore;
  }

  @child
  get draftMoveStore(): DraftMoveStore {
    return createStore(DraftMoveStore, {
      registry: this.sessionRegistry,
      cakeChats: () => this.cakeChatCollectionStore,
      active: () => this.appShellStore.activeConversation,
      navigation: () => this.navigationStore,
      routing: () => this.screenCaptureStore.destinations,
      persist: () => this.props.flushWindowState(),
      createSession: (projectPath) =>
        this.sessionRegistry.pendingSessions.prepareStaged(projectPath, crypto.randomUUID())
          .sessionId,
      workingDirectory: (id) => this.sessionCatalogStore.find(id)?.workingDirectory,
    });
  }

  @child
  get cakeChatOverlayStore(): CakeChatOverlayStore {
    return createStore(CakeChatOverlayStore, {
      client: this.client.electron,
      shell: this.appShellStore,
      catalog: this.sessionCatalogStore,
      registry: this.sessionRegistry,
      cakeChat: () => this.cakeChatCollectionStore,
      navigation: () => this.navigationStore,
      routing: () => this.screenCaptureStore.destinations,
    });
  }

  get connection() {
    return this.props.connection;
  }

  /** The browser app shows its lists before they arrive. An empty one must not look final then. */
  get listsLoading() {
    return this.props.browserHost && !this.props.projection.projects.loaded;
  }

  get desktopConnection() {
    return this.props.desktopConnection;
  }

  get projectCatalogModel() {
    return this.props.projection.projects;
  }
  get sessionCatalogModel() {
    return this.props.projection.sessionCatalog;
  }
  get cakeChatCatalogModel() {
    return this.props.projection.cakeChatCatalog;
  }

  [SessionReferenceContext.provide]() {
    const destinations = () => this.screenCaptureStore.destinations;
    // Names are passive catalog reads; typing must not observe capture routing or appearance.
    const sessionTitle = (sessionId: string) =>
      this.sessionCatalogModel.find(sessionId)?.title ??
      this.cakeChatCatalogModel.find(sessionId)?.title;
    return {
      get destinations() {
        return destinations();
      },
      sessionTitle,
      sessionPurpose: (sessionId: string) => this.sessionCatalogStore.sessionPurpose(sessionId),
    };
  }

  [PromptPostProcessingContext.provide]() {
    return () => this.settingsStore.cakePrompts.postProcessOnSend;
  }

  [SentMessageContext.provide]() {
    return (conversationId: string, sent: "composer" | "answer") => {
      if (sent === "composer") this.conversationModeStore.composerSends(conversationId);
      const sideChat = this.workspaceSession?.conversationSessionStore.sideChatStore.target;
      if (
        conversationId === this.appShellStore.activeConversation?.sessionId ||
        conversationId === sideChat?.chatStore?.id
      )
        this.appShellStore.promoteActiveConversation();
    };
  }

  [DictationContext.provide]() {
    return () => this.dictationStore;
  }

  [ClientContext.provide]() {
    return this.client;
  }

  [TranscriptAttachmentImageCacheContext.provide]() {
    return this.transcriptImageCache;
  }

  [ChatPresentationContext.provide](): ChatPresentationPreferences {
    return {
      hideThinking: () => Boolean(this.settingsStore.providers.piSettings?.hideThinkingBlock),
      workLogPresentation: {
        viewMode: () => this.settingsStore.appearance.workLogViewMode,
        setViewMode: (mode) => this.settingsStore.appearance.setWorkLogViewMode(mode),
        expansion: () => this.settingsStore.appearance.workLogsExpansion,
        setExpansion: (expansion) => this.settingsStore.appearance.setWorkLogsExpansion(expansion),
      },
    };
  }

  [ProjectIdentityContext.provide]() {
    return () => ({
      presets: this.settingsStore.modelPresets.piPresets,
      defaultPresetId: this.settingsStore.modelPresets.defaultPresetId,
      integrationDefault: this.settingsStore.modelPresets.integrationDefault,
      utilityModel: this.settingsStore.utilityModel.model,
    });
  }

  [ModelCatalogContext.provide]() {
    return this.modelCatalogStore;
  }

  [PresetDefaultsContext.provide]() {
    return () => this.settingsStore.modelPresets;
  }

  [UtilityModelContext.provide]() {
    return () => this.settingsStore.utilityModel.model;
  }

  @child
  get modelCatalogStore(): ModelCatalogStore {
    return createStore(ModelCatalogStore);
  }

  [SessionMetadataContext.provide]() {
    return this.sessionMetadataStore;
  }

  [SessionRegistryContext.provide]() {
    return this.sessionRegistry;
  }

  [ProjectPendingSessionsContext.provide]() {
    return this.sessionRegistry.pendingSessions;
  }

  [SessionManagementContext.provide]() {
    return this.sessionManagementStore;
  }

  [ProjectSessionCreationContext.provide]() {
    return this.projectSessionCreationStore;
  }

  [SessionRetirementContext.provide]() {
    return this.sessionRetirementStore;
  }

  [ProjectSessionNavigationContext.provide]() {
    return this.projectWorkbenchStore;
  }

  [SessionPresentationContext.provide]() {
    return this.projectWorkbenchStore.presentationStore;
  }

  [CommandPaneContext.provide]() {
    return this.projectWorkbenchStore.commandPaneStore;
  }

  [SessionContinuationContext.provide]() {
    return this.projectWorkbenchStore.sessionContinuationStore;
  }

  [ProjectOpenContext.provide]() {
    return this.projectWorkbenchStore.projectOpenStore;
  }

  [ToastContext.provide]() {
    return this.toastStore;
  }

  [ProjectCatalogContext.provide]() {
    return this.projectCatalogStore;
  }

  [BrowserPreferencesContext.provide]() {
    return this.settingsStore.browser;
  }

  [ProjectRailInsetContext.provide]() {
    return this.projectRailStore.overlayRight;
  }

  /** Bottom edge of Cake's own controls for widget recordings, while they float over the window. */
  widgetRecordingsBottom = 0;

  [NativeViewTopInsetContext.provide]() {
    return Math.max(
      this.terminalStore.editorTopInset,
      this.projectWorkbenchStore.presentationStore.headerMenuBottom,
      this.widgetRecordingsBottom,
    );
  }

  [HostConnectionContext.provide]() {
    return this.props.connection;
  }

  [ActiveProjectSessionContext.provide]() {
    if (this.appShellStore.applicationSurface) return undefined;
    const context = this.projectWorkbenchStore.sessionContext();
    return context
      ? { sessionId: context.sessionId, workingDirectory: context.workspacePath }
      : undefined;
  }

  [ArtifactNavigationContext.provide]() {
    return (): NavigationContext => {
      const active = this.appShellStore.activeConversation;
      let projectPath: string | undefined;
      let session: NavigationContext["session"] = active ? { ...active } : null;
      const openedFrom = this.props.artifactPage?.sessionId;
      if (openedFrom)
        session = {
          sessionId: openedFrom,
          kind: isProjectChatSessionId(openedFrom)
            ? "project-chat"
            : isCakeChatSessionId(openedFrom)
              ? "cake-chat"
              : "project-session",
        };
      if (active?.kind === "cake-chat") {
        const projectChat = isProjectChatSessionId(active.sessionId);
        projectPath = projectChat
          ? this.cakeChatCollectionStore.summaries.find(
              (chat) => chat.sessionId === active.sessionId,
            )?.projectPath
          : undefined;
        session = {
          sessionId: active.sessionId,
          kind: projectChat ? "project-chat" : "cake-chat",
        };
      } else if (active?.kind === "automation-session") {
        const context = this.automationSessionsStore.selectedSession?.identity.context;
        projectPath = context?._tag === "Project" ? context.projectPath : undefined;
      } else if (
        this.appShellStore.workspace === "project-sessions" ||
        this.appShellStore.workspace === "home"
      ) {
        const selectedDirectory = this.projectWorkbenchStore.projectOpenStore.projectPath;
        projectPath = selectedDirectory
          ? this.sessionCatalogStore.projectPathFor(selectedDirectory)
          : undefined;
        if (active) {
          const summary = this.sessionCatalogStore.find(active.sessionId);
          const directory = this.sessionMetadataStore.workingDirectory(active.sessionId);
          const sessionProject =
            summary?.projectPath ??
            (directory ? this.sessionCatalogStore.projectPathFor(directory) : undefined);
          // Project selection can change independently of the pane's retained session.
          if (!projectPath || sessionProject !== projectPath) session = null;
        }
      }
      return {
        windowId: this.navigationWindowId,
        project: projectPath
          ? { path: projectPath, name: this.projectCatalogStore.nameForPath(projectPath) }
          : null,
        session,
      };
    };
  }

  [ArtifactPresentationContext.provide]() {
    return this.artifactPresentationStore;
  }

  @child
  get artifactViewingStore(): ArtifactViewingStore {
    return createStore(ArtifactViewingStore, { views: () => this.widgetViewsStore.withTools });
  }

  @child
  get artifactPresentationStore(): ArtifactPresentationStore {
    return createStore(ArtifactPresentationStore, {
      activeSessionId: () => this.appShellStore.activeConversation?.sessionId,
    });
  }

  @child
  get artifactMenuStore(): ArtifactMenuStore {
    return createStore(ArtifactMenuStore, {
      model: this.props.projection.artifacts,
      currentSessionId: () => {
        // A change closes the artifact, and this window has no other content.
        if (this.props.artifactPage) return this.props.artifactPage.sessionId;
        const selection = this.appShellStore.selection;
        return selection.kind === "project-session" || selection.kind === "cake-chat"
          ? selection.sessionId
          : undefined;
      },
      artifactsChanged: () => this.props.projection.artifacts.invalidate(),
      clearReferenceOperationError: (lineageId) =>
        this.artifactReferencePreviewStore.clearOperationError(lineageId),
    });
  }

  @child
  get artifactLibraryStore(): ArtifactLibraryStore {
    return createStore(ArtifactLibraryStore, {
      model: this.props.projection.artifacts,
      artifactsChanged: () => this.props.projection.artifacts.invalidate(),
      clearReferenceOperationError: (lineageId) =>
        this.artifactReferencePreviewStore.clearOperationError(lineageId),
    });
  }

  @child
  get artifactReferencePreviewStore(): ArtifactReferencePreviewStore {
    return createStore(ArtifactReferencePreviewStore, {
      model: this.props.projection.artifacts,
      artifactsChanged: () => this.props.projection.artifacts.invalidate(),
    });
  }

  @child
  get inlineArtifactPreviewStore(): InlineArtifactPreviewStore {
    return createStore(InlineArtifactPreviewStore, {
      model: this.props.projection.artifacts,
      references: this.artifactReferencePreviewStore,
    });
  }

  @child
  get widgetViewsStore(): WidgetViewsStore {
    return createStore(WidgetViewsStore, {
      client: this.client,
      speech: () => this.speechCaptureSource,
      silence: () => this.conversationModeStore.exit("dictation-started"),
      voice: {
        mode: this.conversationModeStore,
        target: (sessionId) =>
          this.sessionRegistry.findSession(sessionId)?.conversationTarget ??
          this.cakeChatCollectionStore.registry.find(sessionId)?.conversationMode?.target,
      },
      chat: (sessionId) => this.widgetChat(sessionId),
      chatOpen: (sessionId) =>
        (
          this.sessionRegistry.findSession(sessionId) ??
          this.cakeChatCollectionStore.registry.find(sessionId)
        )?.model.readyForCommands ?? true,
      toasts: this.toastStore,
    });
  }
  /** The browser app records for its Mac. A desktop window records on it. */
  @computed private get speechCaptureSource(): SpeechCaptureSource {
    return this.recordedDictationStore
      ? browserSpeechCapture(this.recordedDictationStore, this.signal)
      : desktopSpeechCapture(this.dictationStore.props, () => this.dictationStore);
  }
  /** Automation sessions take no messages. */
  private widgetChat(sessionId: string): WidgetViewChat | null {
    const page = this.props.artifactPage;
    const kind = isCakeChatSessionId(sessionId)
      ? sessionId === CAKE_CHAT_SESSION_ID
        ? "cake-chat"
        : "project-chat"
      : this.automationSessionsStore.hasSession(sessionId)
        ? undefined
        : "project-session";
    if (!kind) return null;
    return {
      sessionId,
      kind,
      title: this.chatTitle(sessionId) ?? page?.chatTitle ?? "the chat it was opened from",
    };
  }
  private chatTitle(sessionId: string) {
    const title =
      this.sessionCatalogStore.find(sessionId)?.title ??
      this.cakeChatCollectionStore.summaries.find((chat) => chat.sessionId === sessionId)?.title;
    return title?.trim() || undefined;
  }

  private async repairWidget(
    artifact: CakeArtifactV1,
    diagnostic: string,
    shownIn: string | undefined,
  ) {
    const receipt = await this.client.artifacts.repairWidget({
      lineageId: decodeArtifactLineageId(artifact.id),
      revision: decodeArtifactRevisionNumber(artifact.revision),
      text: diagnostic.slice(0, MAX_WIDGET_DIAGNOSTIC),
      ...(shownIn === undefined ? null : { sessionId: shownIn }),
    });
    const { sessionId, title } = receipt;
    const ownWindow = this.props.artifactPage !== undefined;
    if (ownWindow || this.appShellStore.activeConversation?.sessionId !== sessionId)
      this.toastStore.show({
        title: `Repair request sent to “${title}”`,
        message: `For the widget ${artifact.title ?? artifact.id}.`,
        action: {
          label: "Open chat",
          run: () =>
            (ownWindow
              ? this.client.electron.showMainWindow(sessionLink(sessionId))
              : this.navigationStore.openSessionLink(sessionId)
            ).catch((error: unknown) =>
              this.toastStore.show({
                tone: "error",
                title: "Could not open the chat",
                message: error instanceof Error ? error.message : String(error),
              }),
            ),
        },
      });
    return receipt;
  }

  @child
  get inlineWidgetStore(): InlineWidgetStore {
    const shared = {
      views: this.widgetViewsStore,
      repair: (artifact: CakeArtifactV1, diagnostic: string, shownIn: string | undefined) =>
        this.repairWidget(artifact, diagnostic, shownIn),
    };
    // The rest would need a chat in this window.
    if (this.props.artifactPage) return createStore(InlineWidgetStore, shared);
    return createStore(InlineWidgetStore, {
      ...shared,
      composer: () => this.widgetComposerStore,
      openInWidgets: (widget, sessionId, publishedAt) => {
        const lineageId = decodeArtifactLineageId(widget.id);
        const revision = decodeArtifactRevisionNumber(widget.revision);
        this.workspaceNavigatorStore.showWidgetDirectory(
          {
            lineageId,
            revision,
            sessionId,
            title: widget.title ?? widget.id,
            latestRevision: decodeArtifactRevisionNumber(
              this.props.projection.artifacts.find(lineageId)?.latestRevision ?? revision,
            ),
            publishedAt,
          },
          true,
        );
      },
    });
  }

  @child
  get widgetComposerStore(): WidgetComposerStore {
    return createStore(WidgetComposerStore, {
      registry: this.sessionRegistry,
      cakeChats: () => this.cakeChatCollectionStore,
      destinations: () => this.screenCaptureStore.destinations,
      persist: () => this.props.flushWindowState(),
      workingDirectory: (id) => this.sessionCatalogStore.find(id)?.workingDirectory,
    });
  }

  @child
  get widgetDirectoryStore(): WidgetDirectoryStore {
    return createStore(WidgetDirectoryStore, {
      model: this.props.projection.artifacts,
      attachments: this.widgetAttachmentStore,
      visible: () =>
        this.workspaceNavigatorStore.visible && this.workspaceNavigatorStore.showingWidget,
    });
  }

  @child
  get widgetAttachmentStore(): WidgetAttachmentStore {
    return createStore(WidgetAttachmentStore);
  }

  @child
  get fullscreenSurfaceStore(): FullscreenSurfaceStore {
    return createStore(FullscreenSurfaceStore, {
      setOpen: (surfaceId, open) => this.client.electron.setFullscreenSurfaceOpen(surfaceId, open),
    });
  }

  @child
  get newSessionStore(): NewSessionStore {
    return createStore(NewSessionStore, {
      createCakeChat: () => void this.navigationStore.openGlobalChat(),
      createProjectSession: (path) => void this.navigationStore.createSession(path),
    });
  }

  @child
  get uiHintModeStore(): UiHintModeStore {
    return createStore(UiHintModeStore);
  }

  get client() {
    return this.props.client;
  }

  get autoMergeRequests() {
    return this.props.projection.worktreeOperations.autoMergeRequests;
  }
  @child
  get autoMergeStore(): AutoMergeStore {
    return createStore(AutoMergeStore, { operations: this.props.projection.worktreeOperations });
  }
  @child
  get mergeQueueStore(): MergeQueueStore {
    return createStore(MergeQueueStore, {
      operations: this.props.projection.worktreeOperations,
      batches: this.props.projection.mergeBatches,
      log: this.props.projection.mergeCheckLog,
      autoMerge: () => this.autoMergeStore,
      shown: () => {
        const session = this.workspaceSession;
        return session instanceof CakeChatSessionStore && session.mergeQueueShown
          ? this.workspaceProjectPath
          : undefined;
      },
    });
  }
  projectForSession(sessionId: string) {
    return (
      this.cakeChatCollectionStore.summaries.find((chat) => chat.sessionId === sessionId)
        ?.projectPath ?? this.sessionCatalogStore.backgroundSession(sessionId)?.projectPath
    );
  }
  private requireProjectSessionWorkingDirectory(sessionId: string) {
    const workingDirectory = this.sessionMetadataStore.workingDirectory(sessionId);
    if (!workingDirectory) throw new Error("Cake could not find that session");
    return workingDirectory;
  }

  private retainProjectSessionObservation(sessionId: string) {
    const summary = this.sessionCatalogStore.find(sessionId);
    if (summary) this.sessionRegistry.load(sessionId, summary.workingDirectory);
    else this.sessionRegistry.observationRetention.retain(sessionId);
  }

  /** Only a desktop app opens windows. */
  get canOpenArtifactWindow() {
    return !this.props.browserHost;
  }

  /** `sessionId` is the chat that the artifact is opened from, never its creator. */
  async openArtifactWindow(
    lineageId: ArtifactLineageId,
    sessionId?: string,
    state?: ArtifactWindowState,
  ) {
    if (!this.canOpenArtifactWindow)
      throw new Error("Cake's browser version can't open windows. Use the desktop app.");
    const options = { signal: this.signal };
    const chatTitle = sessionId && this.chatTitle(sessionId)?.slice(0, 200);
    // Rejects an unknown artifact here, not in an empty window.
    await this.client.artifacts.referenceMetadata(formatArtifactRef({ lineageId }), options);
    return this.client.electron.openArtifactWindow(
      { ...state, lineageId, ...(sessionId && { sessionId, ...(chatTitle && { chatTitle }) }) },
      options,
    );
  }

  private async prepareSessionChat(sessionId: string) {
    if (this.automationSessionsStore.hasSession(sessionId)) {
      const session = this.automationSessionsStore.loadSession(sessionId);
      if (!session || !(await session.conversationSessionStore.prepareForCommand()))
        throw new Error("Cake could not open that automation session");
      return;
    }
    this.retainProjectSessionObservation(sessionId);
    const session = this.sessionRegistry.findSession(sessionId);
    if (!session || !(await session.conversationSessionStore.prepareForCommand()))
      throw new Error("Cake could not open that session");
  }

  /** Only the main desktop resumes a conversation. This is not a new history or Recents visit. */
  async restoreDesktopConversation() {
    const shell = this.appShellStore;
    const sessionId = shell.savedProjectConversation;
    if (!sessionId || sessionId === CAKE_CHAT_SESSION_ID) return;
    // Don't acknowledge Global Chat while checking whether the previous destination still exists.
    shell.selectWorkspace("home");
    try {
      if (isProjectChatSessionId(sessionId)) {
        const chats = this.cakeChatCollectionStore;
        const chat = await chats.lookup(sessionId);
        if (chat.sessionId !== sessionId || !chat.projectPath) return;
        chats.registry.load(sessionId).showPresentation("normal");
        await chats.open(sessionId);
      } else if (!(await this.projectWorkbenchStore.restoreDesktopSession(sessionId))) return;
      shell.selectWorkspace("project-sessions");
    } catch {
      // A removed project or deleted session can outlive its catalog entry in window history.
    } finally {
      if (shell.workspace === "home") shell.selectWorkspace("cake-chat");
    }
  }

  initialize() {
    this.applicationControlStore.start();
    this.draftMoveStore.offerRecovery();
    return Promise.resolve();
  }

  copyImage(dataUrl: string) {
    return this.client.electron.copyImage(dataUrl, { signal: this.signal });
  }

  openExternalUrl(url: string) {
    return this.client.electron.openExternalUrl(url, { signal: this.signal });
  }

  private projectControlSource(sessionId: string): AgentControlSource {
    const summary = this.sessionCatalogStore.find(sessionId);
    const workingDirectory = this.sessionMetadataStore.workingDirectory(sessionId);
    const projectPath =
      summary?.projectPath ??
      (workingDirectory ? this.sessionCatalogStore.projectPathFor(workingDirectory) : undefined);
    return {
      kind: "project-session",
      sessionId,
      title: summary?.title ?? "Agent session",
      projectName: summary?.projectName ?? "Unknown project",
      workingDirectory: workingDirectory ?? "Unknown working directory",
      ...(projectPath ? { projectPath } : null),
    };
  }

  showTranscriptSelectionContextMenu(input: { canChat: boolean; canAnnotate: boolean }) {
    return this.client.electron.showTranscriptSelectionContextMenu(input, { signal: this.signal });
  }

  @child
  get projectSessionPlacementStore(): ProjectSessionPlacementStore {
    return createStore(ProjectSessionPlacementStore, {
      dismissSecondarySurfaces: () => this.projectWorkbenchStore.dismissSecondarySurfaces(),
      selectSession: (sessionId) => this.navigationStore.selectProjectSession(sessionId),
      showLoadedSession: (sessionId) => this.projectWorkbenchStore.showLoadedSession(sessionId),
    });
  }

  @child
  get sessionRetirementStore(): SessionRetirementStore {
    return createStore(SessionRetirementStore, {
      shell: this.appShellStore,
      catalog: this.sessionCatalogStore,
      registry: this.sessionRegistry,
      layout: this.sessionLayoutStore,
      navigate: (target) => this.navigationStore.navigateToHistoryEntry(target),
      createProjectSession: (projectPath) => this.navigationStore.createSession(projectPath),
      openProjectChat: (projectPath) => this.navigationStore.openProjectChat(projectPath),
    });
  }

  @child
  get projectRemovalStore(): ProjectRemovalStore {
    return createStore(ProjectRemovalStore, {
      cakeChat: () => this.cakeChatCollectionStore,
      catalog: this.sessionCatalogStore,
      registry: this.sessionRegistry,
      layout: this.sessionLayoutStore,
      shell: this.appShellStore,
      navigate: (target) => this.navigationStore.navigateToHistoryEntry(target),
      showEmptyWorkbench: () => this.navigationStore.showEmptyWorkbench(),
    });
  }

  @child
  get sessionLayoutStore(): SessionLayoutStore {
    return createStore(SessionLayoutStore);
  }

  @child
  get sessionRegistry(): SessionRegistryStore {
    return createStore(SessionRegistryStore, {
      catalog: this.sessionCatalogStore,
      operations: this.sessionOperationCoordinator,
      reviews: () => this.reviewsStore,
      sessionModel: (sessionId, workingDirectory) =>
        this.props.projection.projectConversation(sessionId, workingDirectory),
      discussionCatalog: (sessionId) => this.props.projection.discussionCatalog(sessionId),
      subagentCatalog: (sessionId) => this.props.projection.subagentCatalog(sessionId),
      scheduledMessageCatalog: (sessionId) =>
        this.props.projection.scheduledMessageCatalog(sessionId),
      artifactModel: this.props.projection.artifacts,

      selectedSessionId: () => {
        const selection = this.appShellStore.selection;
        return selection.kind === "project-session" ? selection.sessionId : undefined;
      },
      visibleSessionIds: () => {
        // A restored project history cursor isn't a visible pane at Cake Chat startup.
        const active = this.appShellStore.activeConversation;
        return active?.kind === "project-session" ? [active.sessionId] : [];
      },
      worktreeOperation: (workspacePath) =>
        this.props.projection.worktreeOperations.find(workspacePath),
      persistNow: () => this.props.flushWindowState(),
      modelPresets: () => this.settingsStore.modelPresets.presets,
      openModelPresetSettings: () => this.navigationStore.showModelPresetSettings(),
      retirement: this.workingDirectoryRetirementStore,
    });
  }

  @child
  get automationsStore(): AutomationsStore {
    return createStore(AutomationsStore, {
      catalog: this.props.projection.automations,
      waiting: this.props.projection.waitingMessages,
      projectPath: () => this.workspaceProjectPath,
      visible: () => this.automationsVisible,
      projectPathOf: (sessionId) =>
        this.sessionCatalogStore.find(sessionId)?.projectPath ??
        this.cakeChatCatalogModel.sessions.find((chat) => chat.sessionId === sessionId)
          ?.projectPath,
      modelName: (model) =>
        this.settingsStore.modelPresets.presets.find(({ id }) => id === model.preset?.id)?.name,
      openRun: (run) => this.navigationStore.openAutomationRun(run),
    });
  }

  @child
  get automationSessionsStore(): AutomationSessionsStore {
    return createStore(AutomationSessionsStore, {
      projection: this.props.projection,
      operations: this.sessionOperationCoordinator,
      modelPresets: () => this.settingsStore.modelPresets.presets,
      openModelPresetSettings: () => this.navigationStore.showModelPresetSettings(),
    });
  }

  get workspaceSession() {
    const active = this.appShellStore.activeConversation;
    if (this.appShellStore.applicationSurface || active?.kind === "automation-session")
      return undefined;
    return active?.kind === "cake-chat"
      ? this.cakeChatCollectionStore.registry.find(active.sessionId)
      : this.appShellStore.workspace === "project-sessions" ||
          this.appShellStore.workspace === "home"
        ? this.projectWorkbenchStore.activeSession
        : undefined;
  }

  /** Whether the Automations tab shows. */
  get automationsVisible() {
    return this.workspaceNavigatorStore.automationsShown && !this.appShellStore.applicationSurface;
  }

  get workspaceProjectPath() {
    const { workspace, conversation: active } = this.appShellStore.scope;
    if (active?.kind === "cake-chat")
      return this.cakeChatCollectionStore.summaries.find(
        (chat) => chat.sessionId === active.sessionId,
      )?.projectPath;
    if (active?.kind === "automation-session") {
      const run = this.automationSessionsStore.identities.find(
        ({ sessionId }) => sessionId === active.sessionId,
      );
      return run && contextProjectPath(run.context);
    }
    if (workspace !== "project-sessions" && workspace !== "home") return undefined;
    const workingDirectory =
      this.projectWorkbenchStore.activeSession?.workspacePath ??
      this.projectWorkbenchStore.projectOpenStore.projectPath;
    return (
      (active ? this.sessionCatalogStore.find(active.sessionId)?.projectPath : undefined) ??
      (workingDirectory ? this.sessionCatalogStore.projectPathFor(workingDirectory) : undefined)
    );
  }

  private activeTerminalTarget(): TerminalTarget | undefined {
    const selection = this.appShellStore.selection;
    if (selection.kind === "cake-chat") {
      const projectPath = this.workspaceProjectPath;
      return projectPath
        ? {
            workingDirectory: projectPath,
            label: this.projectCatalogStore.nameForPath(projectPath),
          }
        : undefined;
    }
    if (
      selection.kind !== "project-session" ||
      this.sessionRegistry.isForkPreview(selection.sessionId)
    )
      return undefined;
    const summary = this.sessionCatalogStore.find(selection.sessionId);
    if (this.sessionMetadataStore.isResolved(selection.sessionId)) return undefined;
    const workingDirectory = this.sessionMetadataStore.workingDirectory(selection.sessionId);
    if (!workingDirectory) return undefined;
    const projectName =
      summary?.projectName || this.projectCatalogStore.nameForPath(workingDirectory);
    const worktreeName =
      summary && "worktreeName" in summary
        ? summary.worktreeName
        : this.sessionCatalogStore
            .managedWorktree(workingDirectory)
            ?.branch.replace(/^agent\//, "");
    return {
      workingDirectory,
      label: worktreeName ? `${projectName} · ${worktreeName}` : projectName,
    };
  }

  @child
  get terminalStore(): TerminalStore {
    return createStore(TerminalStore, {
      activeTarget: () => this.activeTerminalTarget(),
      retirement: () => this.workingDirectoryRetirementStore,
      toggleAcceleratorHint: () =>
        showsShortcuts()
          ? formatHotkey(this.settingsStore.hotkeys.bindingFor("toggle-terminal"))
          : undefined,
      newTabHotkey: () => this.settingsStore.hotkeys.bindingFor("new-terminal-tab"),
    });
  }

  @child
  get workingDirectoryRetirementStore(): WorkingDirectoryRetirementStore {
    return createStore(WorkingDirectoryRetirementStore, {
      onRetired: (workingDirectories) =>
        this.terminalStore.releaseWorkingDirectories(workingDirectories),
    });
  }

  @child
  get toastStore(): ToastStore {
    return createStore(ToastStore, {});
  }

  @child
  get notificationStore(): NotificationStore {
    return createStore(NotificationStore);
  }

  @child
  get sessionCatalogStore(): SessionCatalogStore {
    return createStore(SessionCatalogStore, {
      model: this.sessionCatalogModel,
      worktrees: this.props.projection.worktrees,
      pendingSessions: () => this.sessionRegistry.pendingSessions.summaries,
    });
  }

  @child
  get conversationActivityStore(): ConversationActivityStore {
    return createStore(ConversationActivityStore, {
      catalog: this.sessionCatalogStore,
      metadata: () => this.sessionMetadataStore,
      openSession: (sessionId) => this.navigationStore.openSessionLink(sessionId),
      selectedSessionId: () => this.appShellStore.activeConversation?.sessionId,
    });
  }

  @child
  get projectCatalogStore(): ProjectCatalogStore {
    return createStore(ProjectCatalogStore, {
      model: this.projectCatalogModel,
      sessions: this.sessionCatalogStore,
    });
  }

  @child
  get projectSettingsStore(): ProjectSettingsStore {
    return createStore(ProjectSettingsStore, {
      autoMergeEnabled: (projectPath) =>
        this.autoMergeStore.forProject(projectPath)?.enabled ?? false,
      mergeQueueModels: () => ({
        ...this.settingsStore.modelChoiceOptions,
        inherited: this.settingsStore.mergeQueueModel.choice,
      }),
    });
  }

  @child
  get projectSessionAttachStore(): ProjectSessionAttachStore {
    return createStore(ProjectSessionAttachStore, {
      openSession: (sessionId) => this.navigationStore.openSession(sessionId),
    });
  }

  @child
  get subagentTranscriptDemand(): SubagentTranscriptDemandStore {
    return createStore(SubagentTranscriptDemandStore);
  }

  /** Retained Project Session targets for lifecycle and catalogs, not transcript demand. */
  get projectSessionObservationTargets() {
    return this.sessionRegistry.observationRetention.sessions
      .filter(
        (session) =>
          (!this.projectWorkbenchStore.integrationUnavailable(session.sessionId) ||
            this.projectWorkbenchStore.readOnlyIntegration(session.sessionId)) &&
          this.projectWorkbenchStore.canObserveWorkingDirectory(session.workspacePath),
      )
      .map((session) => {
        const allowCreate = this.sessionRegistry.pendingSessions.canCreateRuntime(
          session.sessionId,
        );
        // A new identity's runtime starts with the model the user chose for it (81eb383b).
        // A released command-only identity has no transcript and is recreated with that model.
        const configuration = allowCreate
          ? (this.projectSessionCreationStore.request(session.sessionId)?.configuration ??
            this.sessionRegistry.pendingSessions.startedConfiguration(session.sessionId))
          : undefined;
        return {
          sessionId: session.sessionId,
          workingDirectory: session.workspacePath,
          allowCreate,
          ...(configuration ? { configuration } : null),
        };
      });
  }

  /** Staged Project Sessions whose Discussion catalog is observed before they have a transcript. */
  get stagedProjectSessionTargets() {
    return this.sessionRegistry.targets
      .filter(
        (target) =>
          this.sessionRegistry.pendingSessions.isTemporary(target.sessionId) &&
          !this.sessionRegistry.pendingSessions.subject(target.sessionId),
      )
      .map((target) => ({ sessionId: target.sessionId, workingDirectory: target.workspacePath }));
  }

  @child
  get sessionOperationCoordinator(): SessionOperationCoordinatorStore {
    return createStore(SessionOperationCoordinatorStore);
  }

  @child
  get sessionMetadataStore(): SessionMetadataStore {
    return createStore(SessionMetadataStore, {
      projects: this.projectCatalogStore,
      catalog: this.sessionCatalogStore,
      sessions: this.sessionRegistry,
      worktreeOperations: this.props.projection.worktreeOperations,
      globalLabels: () => this.settingsStore.globalLabels.labels,
    });
  }

  @child
  get conversationNavigatorStore(): ConversationNavigatorStore {
    return createStore(ConversationNavigatorStore, {
      projection: this.props.projection,
      catalog: this.sessionCatalogStore,
      registry: this.sessionRegistry,
      sessionList: this.sidebarStore.sessionListStore,
      metadata: this.sessionMetadataStore,
      mergeQueueShown: () => this.mergeQueueStore.shownProject,
      selected: () => {
        const owner = this.appShellStore.activeConversation;
        if (!owner || owner.kind === "automation-session") return undefined;
        const secondary =
          this.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget;
        return secondary?.kind === "subagent" ? secondary : owner;
      },
      interact: (target) => {
        const owner = this.conversationNavigatorStore
          .lineageForTarget(target)
          .findLast(
            (node) => node.target.kind === "project-session" || node.target.kind === "cake-chat",
          )?.target;
        if (owner?.kind === "project-session" || owner?.kind === "cake-chat")
          this.appShellStore.recordConversationInteraction(owner);
      },
      open: (target) => this.navigationStore.openSessionFromNavigator(target),
    });
  }

  @child
  get discussionNavigationStore(): DiscussionNavigationStore {
    return createStore(DiscussionNavigationStore, {
      projection: this.props.projection,
      operations: this.sessionOperationCoordinator,
      lineage: (target) => this.conversationNavigatorStore.lineageForTarget(target),
      openPrimary: async (target) => {
        if (target.kind === "cake-chat") await this.navigationStore.openCakeChat(target.sessionId);
        else await this.navigationStore.openSession(target.sessionId);
      },
      primarySideChat: (sessionId) =>
        (
          this.cakeChatCollectionStore.registry.find(sessionId) ??
          this.sessionRegistry.findSession(sessionId)
        )?.conversationSessionStore.sideChatStore,
      directDiscussion: (sessionId) => {
        const thread = this.props.projection.discussionCatalogs
          .flatMap((catalog) => catalog.threads)
          .find((thread) => thread.sidecarSessionId === sessionId);
        if (!thread) return undefined;
        const cakeChat = this.cakeChatCollectionStore.registry.find(thread.parentSessionId);
        return cakeChat
          ? cakeChat.sideChats.discussionSession(thread.id)
          : this.reviewsStore.discussionSession(thread.id);
      },
      activeOwnerSessionId: () => this.appShellStore.activeConversation?.sessionId,
      activeSecondaryTarget: () =>
        this.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget,
      modelPresets: () => this.settingsStore.modelPresets.presets,
      openModelPresetSettings: () => this.navigationStore.showModelPresetSettings(),
    });
  }

  [WorkspaceNavigatorContext.provide]() {
    return this.workspaceNavigatorStore;
  }

  @child
  get projectRailStore() {
    return createStore(ProjectRailStore, {
      shell: this.appShellStore,
      catalog: this.sessionCatalogStore,
      projects: this.projectCatalogStore,
      chats: this.cakeChatCollectionStore,
      toolbar: this.settingsStore.appearance.leftToolbar,
    });
  }

  @child
  get recentNavigationStore(): RecentNavigationStore {
    return createStore(RecentNavigationStore, {
      shell: this.appShellStore,
      // The drop-down overlay has no project rail to step through.
      recents: () => (this.screenCaptureStore.cakeChatOnly ? [] : this.projectRailStore.recents),
      cancelOpening: () => this.projectWorkbenchStore.cancelPendingNavigation(),
      open: (recent) =>
        recent.kind === "project"
          ? this.navigationStore.openProjectChat(recent.path)
          : this.navigationStore.openSession(recent.sessionId),
      reportError: (error) => this.projectWorkbenchStore.setError(error, "Opening Project Session"),
    });
  }

  @child
  get workspaceNavigatorStore(): WorkspaceNavigatorStore {
    return createStore(WorkspaceNavigatorStore, {
      widgets: () => this.widgetAttachmentStore,
      directory: () => this.widgetDirectoryStore,
      projectPath: () => this.workspaceProjectPath,
      hasMySessions: () => this.conversationNavigatorStore.mySessionsTotal > 0,
      activeSessionId: () => this.appShellStore.activeConversation?.sessionId,
      leaveForm: () => this.navigationStore.leaveAutomationForm(),
      companionSession: () => {
        const session = this.workspaceSession;
        return session && session.presentationMode !== "normal" ? session : undefined;
      },
      leaveTool: () => void this.projectWorkbenchStore.presentationStore.backToAgent(),
      cakeChat: () => this.cakeChatCollectionStore,
      todoLayout: () => this.settingsStore.appearance.todoListLayout,
      continueOpenSubject: (chatId, subject) =>
        this.navigationStore.continueOpenSubject(chatId, subject),
      openProjectTodo: (path, id) => this.navigationStore.openProjectChat(path, id),
      attachTodoContext: (scope, id, name, text) =>
        this.navigationStore.attachTodoContext(scope, id, name, text),
    });
  }

  @child
  get sidebarStore(): SidebarStore {
    return createStore(SidebarStore, {
      catalog: this.sessionCatalogStore,
      openReview: async (sessionId) => {
        await this.semanticReviewStore.open(sessionId);
      },
      createAutomation: (projectPath) =>
        this.navigationStore.createAutomation({ _tag: "Project", projectPath }),
      fastTrack: (sessionId) => this.sessionMetadataStore.fastTrack(sessionId),
      canAttachSession: () => this.projectSessionAttachStore.available(),
      attachSession: (projectPath) => void this.projectSessionAttachStore.show(projectPath),
      cakeChat: () => this.cakeChatCollectionStore,
      namesEverySession: () =>
        this.automationsVisible ||
        this.workspaceSession?.conversationSessionStore.scheduleMessageStore.draft !== undefined,
      selectedConversation: () => {
        const selection = this.appShellStore.selection;
        if (selection.kind === "project-session") return selection;
        return selection.kind === "cake-chat" && selection.sessionId
          ? { kind: "cake-chat", sessionId: selection.sessionId }
          : undefined;
      },
    });
  }

  @child
  get semanticReviewStore(): SemanticReviewStore {
    return createStore(SemanticReviewStore, {
      catalog: this.sessionCatalogStore,
      registry: this.sessionRegistry,
      reviews: this.reviewsStore,
      navigationContext: () => {
        const shell = this.appShellStore;
        const session = this.workspaceSession;
        return JSON.stringify([
          shell.workspace,
          shell.activeConversation?.sessionId,
          session && "workspacePath" in session ? session.workspacePath : undefined,
          session?.presentationMode,
        ]);
      },
    });
  }

  @child
  get reviewsStore(): ReviewsStore {
    return createStore(ReviewsStore, {
      sessionRegistry: this.sessionRegistry,
      projection: this.props.projection,
      operations: this.sessionOperationCoordinator,
      modelPresets: () => this.settingsStore.modelPresets.presets,
      openModelPresetSettings: () => this.navigationStore.showModelPresetSettings(),
    });
  }

  [ConversationModeContext.provide]() {
    return this.conversationModeStore;
  }

  @child
  get speechSettingsStore(): SpeechSettingsStore {
    return createStore(SpeechSettingsStore, {
      client: this.client.speechOutput,
      copyText: (text) => navigator.clipboard.writeText(text),
      createPlayback: () => this.props.speechPlayback ?? createSpeechPlayback(),
    });
  }

  @child
  get speechInputSettingsStore(): SpeechInputSettingsStore {
    return createStore(SpeechInputSettingsStore);
  }

  @child
  get conversationModeStore(): ConversationModeStore {
    const remote = this.remoteVoiceStore;
    const recordings = this.recordedDictationStore;
    return createStore(ConversationModeStore, {
      ...(remote
        ? {
            preferences: remote,
            speech: remote.speech,
            hearing: remote.hearing,
            playback: remote.playback,
            connection: this.props.connection,
            problem: () => remote.problem,
            settings: () => remote.settings,
            enabled: () => remote.enabled,
            textProcessingMode: () => remote.textProcessingMode,
            suspendDictation: async () => recordings?.yieldMicrophone("Voice mode"),
            // Nothing is shared with dictation, and a microphone that opened early closes.
            canReleaseRecognition: () => true,
            claimCapture: () => this.widgetViewsStore.stopRecordings("Voice mode"),
          }
        : {
            preferences: this.speechInputSettingsStore,
            speech: this.client.speechOutput,
            hearing: this.desktopHearing,
            playback: this.props.speechPlayback ?? this.defaultSpeechPlayback,
            settings: () => this.speechSettingsStore.settings,
            enabled: () => this.speechSettingsStore.enabled,
            textProcessingMode: () => this.dictationStore.textProcessingMode,
            suspendDictation: async () => this.dictationStore.pauseCapture("voice-mode"),
            canReleaseRecognition: () => !this.dictationStore.enabled,
            claimCapture: () => {
              this.widgetViewsStore.stopRecordings("Voice mode");
              this.dictationStore.claimCapture();
            },
          }),
      hold: (sessionId, over) => this.voicePresenceStore.hold(sessionId, over),
      onMicrophoneOff: (message) =>
        this.toastStore.show({
          tone: "warning",
          title: "Microphone off",
          message,
          coalesceKey: "voice-mode-microphone-off",
        }),
      postProcess: (input, options) => this.client.workspaces.postProcessDictation(input, options),
      speechEnd: {
        enabled: () => this.settingsStore.speechEndModel.model !== undefined,
        judge: (question, options) => this.client.workspaces.judgeSpeechEnd(question, options),
        onPaused: (problem) =>
          this.toastStore.show({
            tone: "warning",
            title: "End-of-speech model paused",
            message: speechEndPausedMessage(problem),
            coalesceKey: "speech-end-paused",
            action: {
              label: "Open setting",
              run: () => {
                this.settingsStore.requestTarget("models", "speech-end-model-title");
                this.navigationStore.showSettings();
              },
            },
          }),
      },
      otherPlayback: () =>
        this.inlineWidgetStore.speechActive || this.speechSettingsStore.previewing !== undefined,
      onError: (message, details) =>
        this.toastStore.show({
          tone: "error",
          title: "Voice mode unavailable",
          message,
          details,
          coalesceKey: "conversation-mode-error",
          // The browser app has no such page. The message says what to do on the Mac.
          ...(!this.props.browserHost && {
            action: {
              label: "Open Voice & Dictation settings",
              run: () => {
                this.settingsStore.selectPage("voice");
                this.navigationStore.showSettings();
              },
            },
          }),
        }),
      // Voice mode follows the window's focused conversation: a Project Session or Cake Chat.
      activeSessionId: () => this.appShellStore.activeConversation?.sessionId,
    });
  }

  /** Which chat is in voice mode on which device, this one included. */
  @child
  get voicePresenceStore(): VoicePresenceStore {
    return createStore(VoicePresenceStore, {
      client: this.client.voiceMode,
      device: voiceDevice(this.props.browserHost),
      // The chat gets ready while the microphone opens.
      talking: () =>
        this.conversationModeStore.phase !== "active" || this.conversationModeStore.hasFloor,
      onError: (message) =>
        this.toastStore.show({
          tone: "error",
          title: "Could not end voice mode",
          message,
          coalesceKey: "voice-mode-end",
        }),
    });
  }

  @computed private get desktopHearing() {
    return desktopHearing({
      recognition: this.client.dictation,
      microphone: this.props.microphone ?? microphone,
      deviceId: () => this.dictationStore.deviceId,
      prepare: (signal) => this.dictationStore.prepareRecognition(signal),
      allowedVoices: () => this.dictationStore.allowedVoices,
    });
  }

  /** Voice mode of the browser app, on its own microphone and speaker. */
  @child
  get remoteVoiceStore(): RemoteVoiceStore | undefined {
    if (!this.props.browserHost) return undefined;
    return createStore(RemoteVoiceStore, {
      client: this.client.voiceMode,
      connection: this.props.connection,
      recorder: this.props.opusRecorder ?? opusRecorder,
      playback: this.props.speechPlayback,
    });
  }

  /** Only the browser app records for its Mac. A desktop window has its own dictation. */
  @child
  get recordedDictationStore(): RecordedDictationStore | undefined {
    if (!this.props.browserHost) return undefined;
    return createStore(RecordedDictationStore, {
      client: {
        voice: this.client.voiceMode,
        report: (...input) => this.client.recordedDictation.report(...input),
      },
      settings: () =>
        speechRecognitionSettings(this.remoteVoiceStore?.values ?? defaultSpeechInputPreferences),
      connection: this.props.connection,
      recorder: this.props.opusRecorder ?? opusRecorder,
      toasts: this.toastStore,
      process: async (text, options) =>
        this.remoteVoiceStore?.textProcessingMode === "utility"
          ? this.client.workspaces.postProcessDictation(text, options)
          : text,
      beforeCapture: () => {
        this.widgetViewsStore.stopRecordings("Dictation");
        void this.conversationModeStore.exit("dictation-started");
      },
    });
  }

  @child
  get dictationStore(): DictationStore {
    return createStore(DictationStore, {
      preferences: this.speechInputSettingsStore,
      client: this.client.dictation,
      postProcess: (input, options) => this.client.workspaces.postProcessDictation(input, options),
      messagesCleanedOnSend: () => this.settingsStore.cakePrompts.postProcessOnSend,
      microphone: this.props.microphone ?? microphone,
      beforeCapture: () => {
        this.widgetViewsStore.stopRecordings("Dictation");
        return this.conversationModeStore.exit("dictation-started");
      },
      onCaptureTaken: () => {
        this.widgetViewsStore.stopRecordings();
        const { phase } = this.conversationModeStore;
        if (phase === "active" || phase === "preparing")
          void this.conversationModeStore.exit("other-window");
      },
      canReleaseRecognition: () =>
        this.conversationModeStore.phase !== "active" &&
        this.conversationModeStore.phase !== "preparing",
    });
  }

  @child
  get settingsStore(): SettingsStore {
    return createStore(SettingsStore, {
      onSignedOut: () => this.props.browserHistory?.forget(),
      visible: () => this.appShellStore.applicationSurface === "settings",
      draftInChat: (projectPath, text) => this.navigationStore.draftInChat(projectPath, text),
      browserHost: this.props.browserHost,
      dictation: this.dictationStore,
      speech: this.speechSettingsStore,
      speechInput: this.speechInputSettingsStore,
      screenCapture: this.screenCaptureStore,
      desktopConnection: this.props.desktopConnection,
      operations: this.sessionOperationCoordinator,
      mcpProjectSession: () => {
        const origin =
          this.appShellStore.activeConversation ?? this.appShellStore.settingsConversation;
        return origin?.kind === "project-session"
          ? this.sessionRegistry.findSession(origin.sessionId)
          : undefined;
      },
      activeSession: () => {
        const active = this.appShellStore.activeConversation;
        if (active?.kind === "project-session") {
          const session = this.projectWorkbenchStore.activeSession;
          return session?.sessionId === active.sessionId ? session : undefined;
        }
        return active?.kind === "cake-chat"
          ? this.cakeChatCollectionStore.registry.find(active.sessionId)
          : undefined;
      },
    });
  }

  @child
  get extensionUiStore(): ExtensionUiStore {
    return createStore(ExtensionUiStore, {
      activeSessionModel: () => this.projectWorkbenchStore.activeSession?.model,
      noticeSessionId: () => {
        const context = this.projectWorkbenchStore.sessionContext();
        if (context) return context.sessionId;
        // Settings acts on its originating Project Session (native MCP sign-in) while
        // that conversation is hidden; its notices carry the sign-in URL and outcome.
        const origin = this.appShellStore.settingsConversation;
        return origin?.kind === "project-session" ? origin.sessionId : undefined;
      },
      setDraft: (value) => {
        const session = this.projectWorkbenchStore.activeSession;
        if (session)
          session.conversationSessionStore.composerStore.draftStore.setText(
            resolveDraftUpdate(
              value,
              session.conversationSessionStore.composerStore.draftStore.text,
            ),
          );
      },
      requestComposerFocus: () =>
        this.projectWorkbenchStore.activeSession?.conversationSessionStore.composerStore.draftStore.requestFocus(),
    });
  }

  @child
  get sessionManagementStore(): SessionManagementStore {
    return createStore(SessionManagementStore, {
      operations: this.sessionOperationCoordinator,
      catalog: this.sessionCatalogStore,
      globalLabels: () => this.settingsStore.globalLabels.labels,
      reportError: (error) => this.projectWorkbenchStore.setError(error),
    });
  }

  @child
  get projectSessionCreationStore(): ProjectSessionCreationStore {
    return createStore(ProjectSessionCreationStore, {
      operations: this.sessionOperationCoordinator,
      catalog: this.sessionCatalogStore,
      defaultConfiguration: () => this.settingsStore.modelPresets.defaultConfiguration,
      defaultProblem: () => this.settingsStore.modelPresets.integrationDefaultProblem,
      checkDefault: () => this.settingsStore.modelPresets.checkIntegrationDefault(),
      reportError: (error) => this.projectWorkbenchStore.setError(error),
    });
  }

  @child
  get projectWorkbenchStore(): ProjectWorkbenchStore {
    return createStore(ProjectWorkbenchStore, {
      retirement: this.workingDirectoryRetirementStore,
      operations: this.sessionOperationCoordinator,
      reviews: () => this.reviewsStore,
      extensionUi: () => this.extensionUiStore,
      catalog: this.sessionCatalogStore,
      startCakeChat: (prompt) => this.navigationStore.startCakeChat(prompt),
      presentationSession: () =>
        this.projectWorkbenchStore.activeSession?.isForkPreview ? undefined : this.workspaceSession,
      canRestorePresentation: () => !this.appShellStore.applicationSurface,
      presentationProjectPath: () =>
        this.appShellStore.activeConversation?.kind === "project-session"
          ? this.projectWorkbenchStore.activeSession?.workspacePath
          : this.workspaceProjectPath,
      originatingDirectory: () => {
        const active = this.appShellStore.activeConversation;
        return active?.kind === "cake-chat"
          ? this.workspaceProjectPath
          : this.projectWorkbenchStore.activeSession?.workspacePath;
      },
      browserHost: this.props.browserHost,
      editorAvailable: this.props.editorAvailable,
      onBrowserUnavailable: () =>
        this.toastStore.show({
          title: "Browser Mode is desktop-only",
          message: "Open Cake desktop to use Browser Mode.",
          coalesceKey: "browser-mode-unavailable",
        }),
      onWorktreeSessionsResolved: (sessionIds, projectPath, viewedSessionId) =>
        this.sessionRetirementStore.forgetProjectSessions(sessionIds, projectPath, viewedSessionId),
      discardForkPreview: (previewId) => {
        this.sessionLayoutStore.removeSessions([previewId]);
        this.appShellStore.removeSessionsFromHistory([previewId]);
      },
      reconcileForkPreview: (previewId, sessionId) => {
        this.sessionLayoutStore.replaceSession(previewId, sessionId);
        this.appShellStore.replaceProjectSession(previewId, sessionId);
      },
      activeSessionId: () => {
        const active = this.appShellStore.activeConversation;
        return active?.kind === "project-session" ? active.sessionId : undefined;
      },
      restoreStagedSession: (projectPath) => this.navigationStore.restoreStagedSession(projectPath),
      selectSession: (sessionId) => this.navigationStore.selectProjectSession(sessionId),
      onNavigationStart: () => this.recentNavigationStore.cancel(),
      toggleProjectSidebar: () => this.workspaceNavigatorStore.togglePane(),
      projectSidebarWidth: () => 0,
    });
  }

  @child
  get cakeChatCollectionStore(): CakeChatCollectionStore {
    return createStore(CakeChatCollectionStore, {
      catalog: this.cakeChatCatalogModel,
      projectChatLayout: () => this.sessionLayoutStore,
      selectedProjectChatId: () => {
        const active = this.appShellStore.activeConversation;
        return this.appShellStore.workspace === "project-sessions" && active?.kind === "cake-chat"
          ? active.sessionId
          : undefined;
      },
      projectForChat: (sessionId) => {
        const path = this.cakeChatCatalogModel.sessions.find(
          (chat) => chat.sessionId === sessionId,
        )?.projectPath;
        return path ? this.projectCatalogModel.find(path) : undefined;
      },
      cakeChatTodos: () => this.props.projection.cakeChatTodos,
      artifactModel: this.props.projection.artifacts,
      isSelected: () => this.appShellStore.selection.kind === "cake-chat",
      projection: this.props.projection,
      discussionSessionModel: (sessionId, workingDirectory, parentSessionId) =>
        this.props.projection.discussionConversation(sessionId, workingDirectory, parentSessionId),
      modelPresets: () => this.settingsStore.modelPresets.presets,
      defaultConfiguration: () => this.settingsStore.modelPresets.defaultConfiguration,
      openModelPresetSettings: () => this.navigationStore.showModelPresetSettings(),
    });
  }

  @child
  get appShellStore(): AppShellStore {
    return createStore(AppShellStore, {
      focusedSessionId: (workspace) =>
        workspace === "cake-chat"
          ? this.cakeChatCollectionStore.sessionLayoutStore.focusedSessionId
          : workspace === "automation-sessions"
            ? this.automationSessionsStore.selectedSessionId
            : this.sessionLayoutStore.focusedSessionId,
      automationSessionResolved: (sessionId) => this.automationSessionsStore.isResolved(sessionId),
      onProjectSessionSelectionChanged: (current, previous) =>
        this.projectWorkbenchStore.changeSelectedSession(current, previous),
      onProjectSessionResolved: (sessionId, projectPath) => {
        void this.sessionRetirementStore.returnToProjectChatAfterResolution(
          [sessionId],
          sessionId,
          projectPath,
        );
      },
    });
  }

  @child
  get applicationControlStore(): ApplicationControlStore {
    return createStore(ApplicationControlStore, {
      client: this.client,
      host: createRootApplicationControlHost({
        client: this.client,
        signal: this.signal,
        flushWindowState: this.props.flushWindowState,
        appShellStore: this.appShellStore,
        automationSessionsStore: this.automationSessionsStore,
        automationsStore: this.automationsStore,
        applicationControlStore: () => this.applicationControlStore,
        cakeChatCollectionStore: this.cakeChatCollectionStore,
        notificationStore: this.notificationStore,
        projectCatalogStore: this.projectCatalogStore,
        projectWorkbenchStore: this.projectWorkbenchStore,
        projectRemovalStore: this.projectRemovalStore,
        sessionManagementStore: this.sessionManagementStore,
        projectSessionCreationStore: this.projectSessionCreationStore,
        projectSessionAttachStore: this.projectSessionAttachStore,
        sessionCatalogStore: this.sessionCatalogStore,
        sessionLayoutStore: this.sessionLayoutStore,
        workspaceNavigatorStore: this.workspaceNavigatorStore,
        focusedNavigationNode: () => {
          const secondary =
            this.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget;
          if (secondary) return this.conversationNavigatorStore.lineageForTarget(secondary).at(-1);
          const ownerId = this.appShellStore.activeConversation?.sessionId;
          return ownerId ? this.conversationNavigatorStore.lineageFor(ownerId).at(-1) : undefined;
        },
        sessionRegistry: this.sessionRegistry,
        settingsStore: this.settingsStore,
        sessionMetadataStore: this.sessionMetadataStore,
        toastStore: this.toastStore,
        requireProjectSessionWorkingDirectory: (sessionId) =>
          this.requireProjectSessionWorkingDirectory(sessionId),
        prepareSessionChat: (sessionId) => this.prepareSessionChat(sessionId),
        openReview: (sessionId) => this.semanticReviewStore.open(sessionId),
        navigationStore: this.navigationStore,
        openArtifactWindow: (lineageId, sessionId) => this.openArtifactWindow(lineageId, sessionId),
      }),
      operations: this.sessionOperationCoordinator,
      cakeChatRequests: () =>
        this.cakeChatCollectionStore.registry.sessions.flatMap(
          (session) => session.props.controls.requests,
        ),
      projectContext: (sessionId) => {
        const catalogSession = this.sessionCatalogStore.find(sessionId);
        const sourceWorkingDirectory = this.sessionMetadataStore.workingDirectory(sessionId);
        return {
          source: this.projectControlSource(sessionId),
          projectPath:
            catalogSession?.projectPath ??
            (sourceWorkingDirectory
              ? this.sessionCatalogStore.projectPathFor(sourceWorkingDirectory)
              : undefined),
        };
      },
      forkProjectSession: (sourceSessionId, invocation) =>
        this.projectSessionPlacementStore.fork(sourceSessionId, invocation),
      presentForkSession: (invocation) => this.projectSessionPlacementStore.presentFork(invocation),
      openProjectChildSession: (parentSessionId, invocation) =>
        this.projectSessionPlacementStore.openChild(parentSessionId, invocation),
      reportProjectError: (error, context) => this.projectWorkbenchStore.setError(error, context),
      reportCakeChatError: (error, context) =>
        this.cakeChatCollectionStore.reportError(error, context),
    });
  }

  constructor(props: RootStore["props"]) {
    super(props);
    this.effect(() => {
      if (this.props.connection?.connected === false) return;
      const { artifactPage } = this.props;
      untracked(() => {
        if (!artifactPage) return void this.cakeChatCollectionStore.initialize();
        const { detailStore } = this.artifactMenuStore;
        // A reconnection updates an artifact that is shown by itself. It can't finish a first load.
        if (!detailStore.selectedRecord)
          this.artifactMenuStore.open(artifactPage.sessionId, artifactPage.lineageId);
      });
    });
  }
}
