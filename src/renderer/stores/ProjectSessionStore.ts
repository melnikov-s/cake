import { ChatSubjectsStore } from "./ChatSubjectsStore";
import { Store, child, computed, createStore, snapshot, untracked } from "r-state-tree";
import type { SideChatTarget } from "./SideChatStore";
import { applyDiscussionThread } from "../reducers/DiscussionReducer";
import { describeError } from "../lib/error-details";
import {
  ConversationModeContext,
  conversationModeTarget,
  type ConversationModeTarget,
} from "./ConversationModeStore";
import type { StoreEvent } from "../events/StoreEvent";
import type { Conversation } from "../models/Conversation";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import type { SubagentCatalog } from "../models/SubagentCatalog";
import type { ScheduledMessageCatalog } from "../models/ScheduledMessageCatalog";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import { ProjectPendingSessionsContext } from "./context/ProjectPendingSessionsContext";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { ReviewsStore } from "./ReviewsStore";
import { ConversationSessionStore } from "./ConversationSessionStore";
import { ConversationHistoryStore } from "./ConversationHistoryStore";
import { SessionArtifactsStore } from "./SessionArtifactsStore";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import { MessageCommentsStore } from "./MessageCommentsStore";
import { BackgroundJobsStore } from "./BackgroundJobsStore";
import { SubagentActivityStore } from "./SubagentActivityStore";
import { WorktreeStore, type WorktreeStoreProps } from "./WorktreeStore";
import { SessionChangesStore } from "./SessionChangesStore";
import { StagedSessionCommandStore } from "./StagedSessionCommandStore";
import { ClientContext } from "./context/ClientContext";
import { EditorSelectionsStore } from "./EditorSelectionsStore";
import { SessionManagementContext } from "./context/SessionManagementContext";
import { SessionRetirementContext } from "./context/SessionRetirementContext";
import { ProjectSessionCreationContext } from "./context/ProjectSessionCreationContext";
import { ProjectSessionNavigationContext } from "./context/ProjectSessionNavigationContext";
import { SessionPresentationContext } from "./context/SessionPresentationContext";
import { CommandPaneContext } from "./context/CommandPaneContext";
import { SessionContinuationContext } from "./context/SessionContinuationContext";
import { ToastContext } from "./context/ToastContext";
import { SessionRegistryContext } from "./context/SessionRegistryContext";
import { settledSessionActivity, type SessionActivity } from "../lib/session-activity";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";

export type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";

export interface SessionTarget {
  workspacePath: string;
  sessionId: string;
}

export interface ProjectSessionStoreProps extends SessionTarget {
  model: Conversation;
  discussionCatalog: DiscussionCatalog;
  subagentCatalog: SubagentCatalog;
  scheduledMessageCatalog: ScheduledMessageCatalog;
  artifactModel: ArtifactCatalog;
  operations: SessionOperationCoordinatorStore;
  reviews(): ReviewsStore;
  isActive(): boolean;
  isForkPreview?(): boolean;
  integration?(): string | undefined;
  canHandoff?(): boolean;
  /** Catalog summary evidence, available before the session opens. */
  remoteWorkspace?(): boolean;
  worktreeOperation: WorktreeStoreProps["operation"];
  projectName(): string;
  familyId(): string | undefined;
  modelPresets(): readonly ModelPreset[];
  openModelPresetSettings(): void;
  retirement: WorktreeStoreProps["retirement"];
}

/** Owns the view and interaction workflow for one project Pi session. */
export class ProjectSessionStore extends Store<ProjectSessionStoreProps> {
  /** Session-local presentation preference restored when this session is selected. */
  @snapshot presentationMode: ProjectSessionPresentationMode = "normal";
  /** Stable visual key while an optimistic fork becomes its Pi identity. */
  transcriptContinuityKey: string | undefined;
  /** The user may be writing in the composer that the preview showed, so it stays. */
  replacesForkPreview = false;
  @snapshot workspaceChatSidebarVisible = true;
  // Once an inherited owner is confirmed missing, changing window defaults
  // must not authorize this draft to send on another integration.
  @snapshot requiresExplicitModel?: boolean;
  /** The default it was waiting for. That same default may start once it works again. */
  @snapshot blockedDefault?: { presetId: string; integration: string };
  private readSettledTurnRevision = 0;
  private pendingSideChatThreadId: string | undefined;
  private pendingSideChatTarget: SideChatTarget | undefined;
  private sideChatOpeningSlow = false;
  private sideChatOpeningError: string | undefined;
  private creatingSideChat = false;

  constructor(props: ProjectSessionStore["props"]) {
    super(props);
    this.effect(() => {
      if (this.requiresExplicitModel || !this.selected || !this.pending.isTemporary(this.sessionId))
        return;
      const config = this.conversationSessionStore.configurationStore;
      if (!config.needsModelSelection || !config.catalog.integrations.loaded) return;
      const inherited = this.creation.request(this.sessionId)?.inherited;
      if (inherited?.integration && inherited.preset)
        this.blockedDefault = {
          presetId: inherited.preset.id,
          integration: inherited.integration,
        };
      this.requiresExplicitModel = true;
    });
    // Learn that a default was withdrawn while its draft is open, not after the user writes a
    // prompt. Ask once per visit and per change to that default: the answer re-runs this effect.
    let asked: string | undefined;
    this.effect(() => {
      const inherited =
        this.selected && this.pending.isTemporary(this.sessionId)
          ? this.creation.request(this.sessionId)?.inherited
          : undefined;
      const { integrations } = this.conversationSessionStore.configurationStore.catalog;
      const next =
        inherited?.integration && inherited.preset && integrations.available(inherited.integration)
          ? JSON.stringify(inherited)
          : undefined;
      if (next === asked) return;
      asked = next;
      if (next) untracked(() => void this.creation.checkDefault());
    });
    // Only the still-visible request may consume late catalog/sidecar delivery.
    this.reaction(
      () => this.replacesForkPreview && this.hydrated,
      (arrived) => {
        if (arrived) this.replacesForkPreview = false;
      },
    );
    this.reaction(
      () => {
        const threadId = this.pendingSideChatThreadId;
        if (!threadId || !this.isSideChatOpening(this.pendingSideChatTarget)) return undefined;
        const thread = this.sideChatThreads.find((candidate) => candidate.id === threadId);
        const session = this.props.reviews().discussionSession(threadId);
        return thread?.sidecarSessionId && session?.model.readyForCommands ? threadId : undefined;
      },
      (threadId) => {
        if (threadId) this.showSideChat(threadId);
      },
    );
    this.effect(() => {
      const request = this.pendingSideChatTarget;
      if (!request) return;
      const target = this.conversationSessionStore.sideChatStore.target;
      if (target !== request || !target.pending) return;
      const timer = setTimeout(() => {
        this.sideChatOpeningSlow = true;
      }, 10_000);
      return () => clearTimeout(timer);
    });
    // A turn that settles while this session stays selected was seen. Selecting an
    // unread session changes nothing; leaving it (depart) reads it.
    this.reaction(
      () => {
        const draft =
          this.selected && this.pending.isTemporary(this.sessionId)
            ? this.creation.request(this.sessionId)
            : undefined;
        return draft && !draft.needsModelSelection
          ? (draft.configuration?.integration ?? "pi")
          : undefined;
      },
      (integration) => {
        if (integration) void this.creation.loadStagedCommands(this.sessionId);
      },
    );
    this.reaction(
      () => ({ selected: this.selected, revision: this.model.settledTurnRevision }),
      (current, previous) => {
        if (current.selected && previous.selected && current.revision !== previous.revision)
          this.markRead();
      },
    );
  }

  get subject() {
    return this.pending.linkedSubject(this.sessionId);
  }

  @child
  get subjectHistory(): ChatSubjectsStore | undefined {
    const subject = this.subject;
    return (
      subject &&
      createStore(ChatSubjectsStore, {
        key: subject.subjectId,
        sessionId: subject.chatId,
        linkedSessionId: this.sessionId,
        isPending: () => false,
      })
    );
  }

  private get pending() {
    return ProjectPendingSessionsContext.consume(this)!;
  }

  private get creation() {
    return ProjectSessionCreationContext.consume(this)!;
  }

  private get navigation() {
    return ProjectSessionNavigationContext.consume(this)!;
  }

  get isForkPreview() {
    return this.props.isForkPreview?.() ?? false;
  }

  showPresentation(mode: ProjectSessionPresentationMode) {
    this.presentationMode = mode;
  }

  @child
  get editorSelectionsStore(): EditorSelectionsStore {
    return createStore(EditorSelectionsStore, {
      sessionId: this.sessionId,
      openLocation: (location, signal, editorWorkspace) =>
        SessionPresentationContext.consume(this)!.openSelectionLocation(
          this.sessionId,
          location,
          signal,
          editorWorkspace,
        ),
      refreshHighlights: () => SessionPresentationContext.consume(this)!.refreshEditorHighlights(),
    });
  }

  toggleWorkspaceChatSidebar() {
    this.workspaceChatSidebarVisible = !this.workspaceChatSidebarVisible;
  }

  showWorkspaceChatSidebar() {
    this.workspaceChatSidebarVisible = true;
  }

  get model() {
    return this.props.model;
  }
  /** The chosen or bound integration runs in a cloud workspace, never a local checkout. */
  get remoteWorkspace() {
    return (
      this.props.remoteWorkspace?.() === true ||
      this.conversationSessionStore.configurationStore.remoteWorkspace
    );
  }
  get client() {
    return ClientContext.consume(this)!;
  }
  get workspacePath() {
    return this.props.workspacePath;
  }
  get sessionId() {
    return this.props.sessionId;
  }
  @computed
  get sideChatThreads() {
    return this.props.discussionCatalog.threads
      .filter(
        (thread) =>
          thread.status === "open" &&
          (thread.anchor.view === "message" ||
            thread.anchor.view === "artifact" ||
            thread.anchor.view === "session"),
      )
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }
  get canonicalParts() {
    return this.model.uiParts;
  }
  sideChatStreaming(threadId: string) {
    return this.props.reviews().threadStreaming(threadId);
  }

  get isStreaming() {
    return this.model.streaming;
  }
  private get composerOwner() {
    return `session-chat-composer:${this.sessionId}`;
  }

  /** Routes an event only to the session subsystem that authoritatively owns it. */
  receive(event: StoreEvent) {
    if (event.type === "interview-requested") {
      this.conversationSessionStore.receive(event);
      return;
    }
    if (event.type === "operation-completed" || event.type === "operation-failed") {
      if (
        event.operationId &&
        this.props.operations.includes(event.operationId, this.composerOwner)
      )
        this.conversationSessionStore.receive(event);
      return;
    }
    if (event.type === "agent-availability-changed" && event.availability.state === "unavailable") {
      if (this.props.operations.active(this.composerOwner).length > 0)
        this.conversationSessionStore.receive(event);
      this.conversationSessionStore.interviewStore.clearPending();
    }
  }

  get hydrated() {
    return (
      this.isForkPreview ||
      this.pending.isTemporary(this.sessionId) ||
      Boolean(this.model.sessionFile || (this.model.integration && this.model.transcriptCurrent))
    );
  }

  /** Only the previous and next session change selection during navigation. */
  @computed
  private get selected() {
    return this.props.isActive();
  }

  @computed
  get turnActivity(): SessionActivity | "error" | undefined {
    if (this.conversationSessionStore.interviewStore.waiting) return "waiting";
    // Accepted turns include preparation before Pi emits its first streaming event.
    if (this.isStreaming || this.model.activeTurnIds.length > 0) return "running";
    const turn = this.model.settledTurns.at(-1);
    const settled = turn?.stopped
      ? "stopped"
      : settledSessionActivity(turn?.outcome, this.model.lifecycleObserved ? [] : this.model.parts);
    // Retain the work outcome for diagnostics independently of read acknowledgement.
    if (settled === "error" || settled === "stopped") return settled;
    if (this.model.settledTurnRevision <= this.readSettledTurnRevision) return undefined;
    return settled;
  }

  markRead() {
    this.readSettledTurnRevision = this.model.settledTurnRevision;
  }

  depart() {
    this.markRead();
  }

  @computed
  private get gitChecksEnabled() {
    return this.props.isActive() && !this.creation.holdsGitChecks(this.sessionId);
  }

  @child
  get changesStore(): SessionChangesStore {
    return createStore(SessionChangesStore, {
      sessionId: () => this.sessionId,
      workspacePath: () => this.workspacePath,
      enabled: () => this.gitChecksEnabled && !this.isForkPreview,
      isStreaming: () => this.isStreaming,
      worktreeOperation: this.props.worktreeOperation,
      panel: () => this.conversationSessionStore.sideChatStore,
    });
  }

  @child
  get worktreeStore(): WorktreeStore {
    return createStore(WorktreeStore, {
      workspacePath: () => this.workspacePath,
      sessionId: () => this.sessionId,
      enabled: () => this.gitChecksEnabled,
      isStreaming: () => this.isStreaming,
      operation: this.props.worktreeOperation,
      onMergeAndResolveStarted: (operationId) =>
        SessionRegistryContext.consume(this)!.silenceWorktreeLanding(operationId),
      onLanded: async (record, result) => {
        // Automatic landings have one project-owned transient announcement. Their
        // snapshots can be observed by siblings, other windows, or after reconnect.
        if (this.props.worktreeOperation()?.automatic) return;
        if (result.manualResolution && this.selected) {
          await SessionRetirementContext.consume(this)!.returnToProjectChatAfterResolution(
            result.resolvedSessionIds ?? [this.sessionId],
            this.sessionId,
            record.projectPath,
          );
          return;
        }
        if (SessionRegistryContext.consume(this)!.isWorktreeLandingSilent(result.operationId))
          return;
        // Sibling sessions sharing this Working Directory observe the same operation; keying
        // the toast by operation keeps one landing (and its family resolution) to one toast.
        const coalesceKey = `worktree-landed:${result.operationId}`;
        const resolvedCount = result.resolvedSessionIds?.length ?? 0;
        ToastContext.consume(this)!.show(
          !result.resolved
            ? {
                tone: "info",
                title: "Worktree merged",
                message: "Your work was merged back into the project.",
                coalesceKey,
              }
            : resolvedCount > 1
              ? {
                  tone: "info",
                  title: "Sessions merged and resolved",
                  message: `The worktree was merged into the project and ${resolvedCount} sessions were resolved.`,
                  coalesceKey,
                }
              : {
                  tone: "info",
                  title: "Session merged and resolved",
                  message: "This session was merged into the project and resolved.",
                  coalesceKey,
                },
        );
      },
      onDiscarded: () => undefined,
      retirement: this.props.retirement,
      onResolveWorkspace: (workspacePath, options) =>
        this.navigation.resolveWorktreeWorkspace(workspacePath, options),
    });
  }

  @child
  get backgroundJobsStore(): BackgroundJobsStore {
    return createStore(BackgroundJobsStore, {
      sessionId: this.sessionId,
      workingDirectory: () => this.workspacePath,
      model: this.model,
      showEnd: () => this.conversationSessionStore.chatStore.transcriptInteraction.returnToBottom(),
    });
  }

  @child
  get subagentActivityStore(): SubagentActivityStore {
    return createStore(SubagentActivityStore, {
      sessionId: this.sessionId,
      model: this.props.subagentCatalog,
      parts: () => this.canonicalParts,
    });
  }

  openSideChat(threadId: string) {
    if (this.signal.aborted) return false;
    if (this.showSideChat(threadId)) return true;
    const target = this.beginSideChatOpening(threadId);
    // Metadata navigation can precede (or outlive a failed) full catalog stream.
    // An explicit click gets one authoritative read, not an indefinite silent retry.
    if (!this.sideChatThreads.some((thread) => thread.id === threadId && thread.sidecarSessionId))
      void this.hydrateSideChat(threadId, target);
    return true;
  }

  /** The pending pane needs runtime readiness, not a transcript ahead of mounting. */
  get openingDiscussionThread() {
    if (!this.pendingSideChatThreadId || !this.isSideChatOpening(this.pendingSideChatTarget))
      return undefined;
    return this.sideChatThreads.find((thread) => thread.id === this.pendingSideChatThreadId);
  }

  private isSideChatOpening(target: SideChatTarget | undefined) {
    return Boolean(
      target &&
      !this.signal.aborted &&
      this.conversationSessionStore.sideChatStore.target === target,
    );
  }

  private beginSideChatOpening(threadId?: string) {
    this.pendingSideChatThreadId = threadId;
    this.sideChatOpeningSlow = false;
    this.sideChatOpeningError = undefined;
    const target: SideChatTarget = {
      key: threadId ? `opening-discussion:${threadId}` : "creating-side-chat",
      title: "Side chat",
      pending: {
        message: () => {
          if (this.sideChatOpeningError) return this.sideChatOpeningError;
          const session = threadId ? this.props.reviews().discussionSession(threadId) : undefined;
          const error =
            session?.model.lifecycleError || this.props.discussionCatalog.observationError;
          if (error) return `Could not open side chat: ${error}`;
          if (!threadId)
            return this.sideChatOpeningSlow
              ? "Still creating side chat. Close to cancel opening; creation may still finish."
              : "Creating side chat…";
          return this.sideChatOpeningSlow
            ? "Side chat exists, but is not ready to open. Retry opening or close and try again."
            : "Side chat exists. Opening…";
        },
      },
    };
    if (threadId) target.pending.retry = () => this.openSideChat(threadId);
    this.pendingSideChatTarget = target;
    this.conversationSessionStore.sideChatStore.open(target);
    return target;
  }

  private async hydrateSideChat(threadId: string, target: SideChatTarget) {
    try {
      const threads = await this.client.discussionSessions.list(
        { parentSessionId: this.sessionId, workingDirectory: this.workspacePath },
        { signal: this.signal },
      );
      if (!this.isSideChatOpening(target)) return;
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (!thread) throw new Error("Side chat was not found. Refresh the Session and try again.");
      // A live catalog update may already have delivered a newer linked row.
      if (
        !this.sideChatThreads.some(
          (candidate) => candidate.id === threadId && candidate.sidecarSessionId,
        )
      )
        applyDiscussionThread(this.props.discussionCatalog, thread);
    } catch (error) {
      if (this.isSideChatOpening(target)) this.sideChatOpeningError = describeError(error).message;
    }
  }

  private showSideChat(threadId: string) {
    const thread = this.sideChatThreads.find((candidate) => candidate.id === threadId);
    const session = this.props.reviews().discussionSession(threadId);
    const chatStore = session?.chatStore;
    if (!thread?.sidecarSessionId || !session || !chatStore || !session.model.readyForCommands)
      return false;
    this.pendingSideChatThreadId = undefined;
    this.pendingSideChatTarget = undefined;
    this.conversationSessionStore.sideChatStore.open({
      key: `discussion:${thread.id}`,
      navigationTarget: {
        kind: "side-chat",
        sessionId: thread.sidecarSessionId,
        parentSessionId: thread.parentSessionId,
        threadId: thread.id,
      },
      title: "Side chat",
      currentTitle: () => thread.title || "Side chat",
      resolve: () => this.props.reviews().resolveThread(threadId),
      chatStore,
      owned: () => this.props.reviews().discussionSession(threadId)?.chatStore === chatStore,
    });
    return true;
  }

  /** Starts a side chat as `/sidechat` does; an empty prompt opens a draft side chat. */
  async createSideChat(prompt: string) {
    if (this.pending.isTemporary(this.sessionId)) return false;
    if (!prompt) {
      this.messageCommentsStore.prepareSessionDraft();
      const draft = this.messageCommentsStore.draftChatStore;
      this.conversationSessionStore.sideChatStore.open({
        key: "session-side-chat-draft",
        title: "Side chat",
        chatStore: draft,
        owned: () => this.messageCommentsStore.draftChatStore === draft,
      });
      return true;
    }
    if (this.creatingSideChat)
      throw new Error("Side chat creation is already in progress. Wait before trying again.");
    this.creatingSideChat = true;
    const target = this.beginSideChatOpening();
    try {
      const threadId = await this.props
        .reviews()
        .createSideChat(
          { sessionId: this.sessionId, workingDirectory: this.workspacePath },
          prompt,
        );
      if (!threadId) return false;
      if (this.isSideChatOpening(target)) this.openSideChat(threadId);
      // Accepted creation consumes the command even if the user closed its opening panel.
      return true;
    } catch (error) {
      if (this.isSideChatOpening(target)) this.conversationSessionStore.sideChatStore.close();
      throw error;
    } finally {
      this.creatingSideChat = false;
    }
  }

  get conversationTarget(): ConversationModeTarget {
    return conversationModeTarget({
      sessionId: this.sessionId,
      integration: () => this.model.integration,
      parts: () => this.model.uiParts,
      busy: () => this.model.streaming || this.model.activeTurnIds.length > 0,
      waiting: () =>
        this.conversationSessionStore.chatStore.submitting ||
        this.conversationSessionStore.chatStore.queuedPrompts.length > 0,
      composer: () => this.conversationSessionStore.chatStore,
      canEnter: () =>
        this.props.isActive() &&
        !this.navigation.submitProblem(this.sessionId) &&
        !this.pending.isTemporary(this.sessionId),
    });
  }

  @child
  get stagedCommandStore(): StagedSessionCommandStore {
    return createStore(StagedSessionCommandStore);
  }

  @child
  get history(): ConversationHistoryStore {
    return createStore(ConversationHistoryStore, { model: this.model });
  }

  @child
  get conversationSessionStore(): ConversationSessionStore {
    // Bind Project Session policy here; shared conversations/composers remain
    // reusable without depending on Project-only ambient capabilities.
    const creation = this.creation;
    const management = SessionManagementContext.consume(this)!;
    const pending = ProjectPendingSessionsContext.consume(this)!;
    return createStore(ConversationSessionStore, {
      sessionId: this.sessionId,
      model: this.model,
      operations: this.props.operations,
      submitProblem: (unselected) => this.navigation.submitProblem(this.sessionId, unselected),
      sideChatTabs: {
        entries: () =>
          this.sideChatThreads
            .filter((thread) => Boolean(thread.sidecarSessionId))
            .toSorted(
              (left, right) =>
                left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
            )
            .map((thread) => ({
              id: thread.id,
              title:
                thread.title ||
                thread.anchor.selectedText ||
                thread.textParts.find((part) => part.role === "user")?.text ||
                "Side chat",
            })),
        select: (threadId) => {
          this.openSideChat(threadId);
        },
      },
      startSession: (input) => creation.start(this.sessionId, input),
      createsRuntime: () => pending.canCreateRuntime(this.sessionId),
      ensureSessionActive: () => management.ensureSessionActive(this.sessionId),
      composer: {
        projectPath: () => this.workspacePath,
        presentationMode: () => this.presentationMode,
        responseMode: (edit) =>
          ConversationModeContext.consume(this)?.captureResponseMode(this.sessionId, edit) ??
          "text",
        openCommandPane: (pane) => CommandPaneContext.consume(this)!.open(pane),
        createSideChat: (prompt) => this.createSideChat(prompt),
        renameSession: (name) => management.renameSession(this.sessionId, name),
        toolPruneSession: (entryId) =>
          SessionContinuationContext.consume(this)!.toolPruneAt(entryId),
        isDeferredSession: (sessionId) => pending.isTemporary(sessionId),
        editorText: (entryId) =>
          this.model.tree.find((entry) => entry.piId === entryId)?.editorText,
      },
      configuration: {
        deferredNewSession: () => pending.isTemporary(this.sessionId),
        integration: this.props.integration,
        allowIntegrationSelection: true,
        canHandoff: () =>
          Boolean(
            this.props.canHandoff?.() &&
            !this.isForkPreview &&
            !this.remoteWorkspace &&
            !this.props.familyId() &&
            !this.isStreaming &&
            !this.model.activeTurnIds.length &&
            !this.conversationSessionStore.chatStore.queuedPrompts.length,
          ),
        handoff: async (configuration) => {
          const { sessionId } = await this.client.projectSessions.handoff(
            { sessionId: this.sessionId, configuration },
            { signal: this.signal },
          );
          if (!this.signal.aborted && this.selected) await this.navigation.openSession(sessionId);
        },
        effectiveConfiguration: () => creation.request(this.sessionId)?.configuration,
        needsModelSelection: () => creation.request(this.sessionId)?.needsModelSelection ?? false,
        modelProblem: () => creation.request(this.sessionId)?.modelProblem,
        setPendingConfiguration: (configuration) =>
          pending.setConfiguration(this.sessionId, configuration),
      },
      chat: {
        history: this.history,
        modelPickerVisible: () => !this.isForkPreview,
        conversationMode: ConversationModeContext.consume(this)
          ? { workflow: ConversationModeContext.consume(this)!, target: this.conversationTarget }
          : undefined,
        commands: () =>
          pending.isTemporary(this.sessionId)
            ? this.conversationSessionStore.configurationStore.needsModelSelection
              ? []
              : this.stagedCommandStore.commands
            : this.model.commands,
        placeholder: () =>
          this.isStreaming
            ? "Add the next instruction…"
            : `Ask Cake to work in ${this.props.projectName()}…`,
        inputLabel: () => "Message",
        suggestFiles: (prefix) =>
          this.conversationSessionStore.composerStore.draftStore.suggestFiles(prefix),
        scheduledMessages: {
          messages: () => this.props.scheduledMessageCatalog.messages,
          cancel: (id) => this.client.scheduledMessages.cancel(id, { signal: this.signal }),
        },
        messagesArrived: () => this.hydrated,
        fallbackError: () => ({
          message: this.stagedCommandStore.error,
          details: this.stagedCommandStore.errorDetails,
        }),
      },
      modelPresets: this.props.modelPresets,
      openModelPresetSettings: this.props.openModelPresetSettings,
    });
  }

  @child
  get sessionArtifactsStore(): SessionArtifactsStore {
    return createStore(SessionArtifactsStore, {
      sessionId: this.sessionId,
      model: this.props.artifactModel,
      enabled: () => Boolean(this.model.sessionFile) && !this.pending.isTemporary(this.sessionId),
    });
  }

  @child
  get messageCommentsStore(): MessageCommentsStore {
    return createStore(MessageCommentsStore, {
      catalog: () => this.props.discussionCatalog,
      host: this.props.reviews,
      context: () => ({ sessionId: this.sessionId }),
      onThreadCreated: (threadId) => {
        // The selection draft in the side chat becomes the thread's own chat,
        // which carries the shared queue, stop, and reply behavior.
        const sideChat = this.conversationSessionStore.sideChatStore;
        if (sideChat.target?.chatStore !== this.messageCommentsStore.draftChatStore) return;
        // Keep the submitted input visible while catalog/sidecar hydration catches up.
        this.pendingSideChatThreadId = threadId;
        this.pendingSideChatTarget = sideChat.target;
        this.showSideChat(threadId);
      },
    });
  }
}
