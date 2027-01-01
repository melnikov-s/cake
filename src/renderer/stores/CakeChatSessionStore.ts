import type { ChatStore } from "./ChatStore";
import type { Project } from "../models/Project";
import type { CakeChatTodoList } from "../models/CakeChatTodoList";
import {
  CAKE_CHAT_SESSION_ID,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { CAKE_CHAT_TODO_SCOPE, type ProjectTodo } from "../../contracts/projects/project-todos";
import {
  recommendedNext,
  type RecommendedNext,
  DISCUSSION_AGE_MS,
} from "../../contracts/projects/todo-recommendations";
import { ProjectTodosStore } from "./ProjectTodosStore";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import { ToastContext } from "./context/ToastContext";
import { describeError } from "../lib/error-details";
import { workspaceAccessoryOverlays } from "../lib/phone-layout";
import { Store, child, computed, createStore, snapshot } from "r-state-tree";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import { EditorSelectionsStore } from "./EditorSelectionsStore";
import { SessionPresentationContext } from "./context/SessionPresentationContext";
import type { Conversation } from "../models/Conversation";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import { ClientContext } from "./context/ClientContext";
import { ProjectChatScrollNavigatorStore } from "./ProjectChatScrollNavigatorStore";
import { ConversationHistoryStore } from "./ConversationHistoryStore";
import { ConversationSessionStore } from "./ConversationSessionStore";
import type { ComposerDeliveryInput } from "./ConversationComposerStore";
import type { CakeChatPendingSessionsStore } from "./CakeChatPendingSessionsStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { CakeChatTarget } from "../../contracts/cake-chats/cake-chat-data";
import type { CakeChatControls } from "../models/CakeChatControls";
import type { SubagentCatalog } from "../models/SubagentCatalog";
import type { ScheduledMessageCatalog } from "../models/ScheduledMessageCatalog";
import { SubagentActivityStore } from "./SubagentActivityStore";
import { SessionArtifactsStore } from "./SessionArtifactsStore";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import { CakeChatSideChatsStore } from "./CakeChatSideChatsStore";
import { MessageCommentsStore } from "./MessageCommentsStore";
import { ConversationModeContext, conversationModeTarget } from "./ConversationModeStore";

/** The backend forgets a window that says nothing for three times this long. */
const VOICE_REPORT_INTERVAL_MS = 15_000;
type VoiceReport = "off" | "quiet" | "talking";

export interface CakeChatSessionStoreProps {
  sharedFocusRevision?(scope: string): string;
  sessionId: string;
  project?(): Project | undefined;
  /** Global Cake Chat's own to-do list; only the global chat uses it. */
  cakeChatTodos?(): CakeChatTodoList | undefined;
  model: Conversation;
  artifactModel: ArtifactCatalog;
  controls: CakeChatControls;
  subagentCatalog: SubagentCatalog;
  /** Durable scheduled messages addressed to this chat, including its own check-ins. */
  scheduledMessageCatalog: ScheduledMessageCatalog;
  /** Side chats branched from this Cake Chat's messages. */
  discussionCatalog: DiscussionCatalog;
  discussionSessionModel(
    sessionId: string,
    workingDirectory: string,
    parentSessionId: string,
  ): Conversation;
  target(): CakeChatTarget;
  pendingSessions: CakeChatPendingSessionsStore;
  operations: SessionOperationCoordinatorStore;
  modelPresets(): readonly ModelPreset[];
  openModelPresetSettings(): void;
}

/** Owns the configuration and shared conversation input workflow for one Cake Chat session. */
export class CakeChatSessionStore extends Store<CakeChatSessionStoreProps> {
  @snapshot presentationMode: ProjectSessionPresentationMode = "normal";
  @snapshot workspaceChatSidebarVisible = true;

  /** The project's merge queue is open in place of this chat. Any other view of it closes that. */
  mergeQueueShown = false;

  showPresentation(mode: ProjectSessionPresentationMode) {
    this.presentationMode = mode;
    this.mergeQueueShown = false;
  }
  showMergeQueue() {
    this.showPresentation("normal");
    this.mergeQueueShown = true;
  }
  toggleWorkspaceChatSidebar() {
    this.workspaceChatSidebarVisible = !this.workspaceChatSidebarVisible;
  }
  showWorkspaceChatSidebar() {
    this.workspaceChatSidebarVisible = true;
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

  /** Opened, but not yet reported as opened by the backend. The next one shows meanwhile. */
  private openedTodoId: string | undefined;
  recommendationBusy = false;
  private recommendationTime = Date.now();
  private pendingSideChatThreadId: string | undefined;
  private sourceNavigation: { chat: ChatStore; entryId: string } | undefined;

  constructor(props: CakeChatSessionStore["props"]) {
    super(props);
    this.effect(() => {
      const now = Math.max(this.recommendationTime, Date.now());
      const deadlines = this.props
        .project?.()
        ?.todoRecommendations.discussions?.map(({ at }) => at + DISCUSSION_AGE_MS)
        .filter((at) => at > now);
      if (!deadlines?.length) return;
      const timer = setTimeout(
        () => {
          this.recommendationTime = Date.now();
        },
        Math.min(...deadlines) - now,
      );
      return () => clearTimeout(timer);
    });
    this.reaction(
      () => this.openedTodoIds.includes(this.openedTodoId ?? ""),
      (reported) => {
        if (reported) this.openedTodoId = undefined;
      },
    );
    this.reaction(
      () => this.lastPutOff,
      (id) => {
        if (id === this.openedTodoId) this.openedTodoId = undefined;
      },
    );
    // A new side chat is listed before its sidecar conversation is live; it
    // opens once the thread's own conversation Store exists.
    this.reaction(
      () =>
        Boolean(
          this.pendingSideChatThreadId &&
          this.sideChatThreads.some((thread) => thread.id === this.pendingSideChatThreadId) &&
          this.sideChats.chatStore(this.pendingSideChatThreadId),
        ),
      (ready) => {
        if (ready && this.pendingSideChatThreadId) this.openSideChat(this.pendingSideChatThreadId);
      },
    );
    // Source links can open a cold sidecar before its first snapshot arrives.
    this.reaction(
      () => {
        const request = this.sourceNavigation;
        if (!request) return undefined;
        const current =
          this.conversationSessionStore.sideChatStore.target?.chatStore === request.chat;
        const part = current
          ? request.chat.parts.find(
              (part) =>
                ("entryId" in part && part.entryId === request.entryId) ||
                part.id === request.entryId,
            )
          : undefined;
        return { request, current, part };
      },
      (result) => {
        if (!result || (result.current && !result.part)) return;
        this.sourceNavigation = undefined;
        if (result.part)
          result.request.chat.transcriptInteraction.navigateToMessage(result.part.id);
      },
    );
    // While the user talks with this Project Chat, nothing but their own words starts a turn.
    let reported = false;
    const voiceId = crypto.randomUUID();
    const reportVoice = (report: VoiceReport) => {
      const { client, sessionId } = this;
      void Promise.resolve()
        .then(() => client.cakeChats.reportVoice({ sessionId, voiceId, report }))
        .catch(() => undefined);
    };
    this.effect(() => {
      const { voiceReport } = this;
      if (!reported && voiceReport === "off") return;
      reported = voiceReport !== "off";
      reportVoice(voiceReport);
      if (!reported) return;
      const timer = setInterval(() => reportVoice(voiceReport), VOICE_REPORT_INTERVAL_MS);
      return () => clearInterval(timer);
    });
    this.effect(() => () => {
      if (reported) reportVoice("off");
    });
    // Unsent text holds interrupt-policy session results back until it is sent or cleared.
    this.reaction(
      () => this.conversationSessionStore.chatStore.draft.trim().length > 0,
      (composing) => {
        void Promise.resolve()
          .then(() =>
            this.client.cakeChats.setComposing(
              { composing, sessionId: this.sessionId },
              { signal: this.signal },
            ),
          )
          .catch(() => undefined);
      },
    );
  }

  @computed
  private get voiceReport(): VoiceReport {
    const voice = ConversationModeContext.consume(this);
    if (!this.isProjectChat || voice?.sessionId !== this.sessionId) return "off";
    // The chat gets ready while the microphone opens.
    if (voice.phase === "preparing") return "talking";
    if (voice.phase !== "active") return "off";
    return voice.hasFloor ? "talking" : "quiet";
  }
  get model() {
    return this.props.model;
  }
  get client() {
    return ClientContext.consume(this)!;
  }
  get sessionId() {
    return this.props.sessionId;
  }
  get isProjectChat() {
    return isProjectChatSessionId(this.sessionId);
  }
  get streaming() {
    return this.model.streaming;
  }
  @child
  get subagentActivityStore(): SubagentActivityStore {
    return createStore(SubagentActivityStore, {
      sessionId: this.sessionId,
      model: this.props.subagentCatalog,
      parts: () => this.model.uiParts,
      focusedTodos: () => this.todos.focusedItems,
    });
  }

  @child
  get sessionArtifactsStore(): SessionArtifactsStore {
    return createStore(SessionArtifactsStore, {
      sessionId: this.sessionId,
      model: this.props.artifactModel,
    });
  }

  @child
  get todos(): ProjectTodosStore {
    return createStore(ProjectTodosStore, {
      conversationId: this.sessionId,
      sharedFocusRevision: this.props.sharedFocusRevision,
      list: () => {
        if (this.sessionId === CAKE_CHAT_SESSION_ID) {
          const owner = this.props.cakeChatTodos?.();
          return owner && { scope: CAKE_CHAT_TODO_SCOPE, chat: "Cake Chat" as const, owner };
        }
        const project = this.sessionId.startsWith("project-chat:")
          ? this.props.project?.()
          : undefined;
        return project && { scope: project.path, chat: "Project Chat" as const, owner: project };
      },
      registeredLists: () => {
        if (this.sessionId !== CAKE_CHAT_SESSION_ID) return undefined;
        const catalog = ProjectCatalogContext.consume(this);
        return catalog?.orderedProjectPaths.map((path) => {
          const project = catalog.find(path)!;
          return {
            scope: path,
            chat: "Project Chat" as const,
            owner: project,
          };
        });
      },
      pane: () => WorkspaceNavigatorContext.consume(this)!.todoPane(this.sessionId),
      attachTodoContext: (scope, id, name, text) =>
        WorkspaceNavigatorContext.consume(this)!.attachTodoContext(scope, id, name, text),
    });
  }

  @child
  get sideChats(): CakeChatSideChatsStore {
    return createStore(CakeChatSideChatsStore, {
      catalog: this.props.discussionCatalog,
      discussionSessionModel: this.props.discussionSessionModel,
      parent: () => this.model,
      sendQueuedToSideChat: (sessionId, partId) => this.sendQueuedToSideChat(sessionId, partId),
      parentBusy: () => {
        const chat = this.conversationSessionStore.chatStore;
        return chat.loading || chat.queuedPrompts.length > 0;
      },
      configuration: () => this.conversationSessionStore.configurationStore,
      operations: this.props.operations,
      modelPresets: this.props.modelPresets,
      openModelPresetSettings: this.props.openModelPresetSettings,
    });
  }

  /** Open side chats for the header menu. */
  get sideChatThreads() {
    return this.sideChats.openThreads;
  }

  sideChatStreaming(threadId: string) {
    return this.sideChats.threadStreaming(threadId);
  }

  @child
  get messageCommentsStore(): MessageCommentsStore {
    return createStore(MessageCommentsStore, {
      catalog: () => this.props.discussionCatalog,
      host: () => this.sideChats,
      context: () => ({ sessionId: this.sessionId }),
      onThreadCreated: (threadId) => {
        // The draft in the side chat panel becomes the thread's own chat, which
        // carries the shared queue, stop, and reply behavior.
        const sideChat = this.conversationSessionStore.sideChatStore;
        if (sideChat.target?.chatStore !== this.messageCommentsStore.draftChatStore) return;
        this.pendingSideChatThreadId = threadId;
        this.openSideChat(threadId);
      },
    });
  }

  openSideChat(threadId: string, sourceEntryId?: string) {
    // Metadata discovery precedes full thread hydration when navigating a cold owner.
    this.pendingSideChatThreadId = threadId;
    // Imported dialogue's Source links can inspect a resolved thread without restoring it.
    const thread = sourceEntryId
      ? this.sideChats.discussionSession(threadId)?.thread
      : this.sideChatThreads.find((candidate) => candidate.id === threadId);
    const chatStore = this.sideChats.chatStore(threadId);
    if (!thread || !chatStore || !thread.sidecarSessionId) return false;
    this.pendingSideChatThreadId = undefined;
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
      merge: this.sideChats.discussionSession(threadId)?.mergeStore,
      resolve: () => this.sideChats.resolveThread(threadId),
      chatStore,
      owned: () => this.sideChats.chatStore(threadId) === chatStore,
    });
    this.sourceNavigation = sourceEntryId ? { chat: chatStore, entryId: sourceEntryId } : undefined;
    return true;
  }

  private async sendQueuedToSideChat(sessionId: string, partId: string) {
    const threadId = await this.sideChats.createQueuedThread(sessionId, partId);
    this.pendingSideChatThreadId = threadId;
    this.openSideChat(threadId);
  }

  /** Starts a side chat as `/sidechat` does; an empty prompt opens a draft side chat. */
  async createSideChat(prompt: string) {
    const hasCompletedReply = this.model.uiParts.some(
      (part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        part.status === "complete" &&
        Boolean(part.entryId),
    );
    if (!hasCompletedReply) throw new Error("Side chats require a completed assistant response");
    // A command has no selection; let the native fork choose its latest settled context
    // without presenting that reply as a user-selected source message.
    if (prompt) {
      const threadId = await this.messageCommentsStore.createThread(undefined, prompt, []);
      if (!threadId) throw new Error(this.sideChats.error ?? "Could not create side chat");
      this.pendingSideChatThreadId = threadId;
      this.openSideChat(threadId);
      return true;
    }
    this.messageCommentsStore.prepareSessionDraft();
    const draft = this.messageCommentsStore.draftChatStore;
    this.conversationSessionStore.sideChatStore.open({
      key: "message-side-chat-draft",
      title: "Side chat",
      chatStore: draft,
      owned: () => this.messageCommentsStore.draftChatStore === draft,
    });
    return true;
  }

  private get openedTodoIds(): readonly string[] {
    return ProjectCatalogContext.consume(this)?.openedTodoIds ?? [];
  }

  private get lastPutOff() {
    return this.props.project?.()?.todoRecommendations.later.at(-1);
  }

  /** The to-do to finish next. The backend derives the same one from the same saved order. */
  @computed
  get composerRecommendation(): RecommendedNext | undefined {
    const project = this.isProjectChat ? this.props.project?.() : undefined;
    const catalog = ProjectCatalogContext.consume(this);
    if (!project || !catalog) return undefined;
    return recommendedNext(
      project.todos.items,
      project.todoRecommendations,
      catalog.linkedWork,
      new Set(
        [...this.openedTodoIds, this.openedTodoId, catalog.currentSubjectId(project.path)].filter(
          (id) => id !== undefined,
        ),
      ),
      Math.max(this.recommendationTime, Date.now()),
    );
  }

  async answerRecommendation({ id, skips }: RecommendedNext, choice: "skip" | "keep") {
    const project = this.props.project?.();
    if (!project || this.recommendationBusy) return;
    this.recommendationBusy = true;
    try {
      await this.client.projectTodos.answerRecommendation(
        { scope: project.path, id, choice, skips },
        { signal: this.signal },
      );
    } catch (error) {
      this.showRecommendationError("Could not change the recommendation", error);
    } finally {
      if (!this.signal.aborted) this.recommendationBusy = false;
    }
  }

  private showRecommendationError(title: string, error: unknown) {
    if (this.signal.aborted) return;
    ToastContext.consume(this)?.show({
      title,
      message: describeError(error).message,
      tone: "error",
    });
  }

  async openRecommendedTodo(id: string) {
    const project = this.props.project?.();
    if (!project || this.signal.aborted || this.recommendationBusy) return;

    // Reveal the owner where the click happened. Don't navigate after the RPC:
    // the user may have changed tabs or conversations while admission was pending.
    const navigator = WorkspaceNavigatorContext.consume(this);
    if (navigator?.inCompanion) navigator.showChat();
    else if (navigator && workspaceAccessoryOverlays()) navigator.close();

    const interaction = this.conversationSessionStore.chatStore.transcriptInteraction;
    this.recommendationBusy = true;
    this.openedTodoId = id;
    const revision = interaction.beginResultReveal("bottom");
    try {
      const receipt = await this.client.projectTodos.discussRecommendation(
        { scope: project.path, id },
        { signal: this.signal },
      );
      if (this.signal.aborted) return;
      // Otherwise the catalog reports it in a moment.
      if (!receipt || this.lastPutOff === id) this.openedTodoId = undefined;
      if (!receipt) {
        interaction.cancelResultReveal(revision);
        return;
      }
      if (interaction.resultReveal?.revision !== revision) return;
      this.todos.clearFocus();
      interaction.completeResultReveal(revision, [], receipt.turnId);
    } catch (error) {
      if (this.signal.aborted) return;
      this.openedTodoId = undefined;
      interaction.cancelResultReveal(revision);
      this.showRecommendationError("Could not open recommendation", error);
    } finally {
      if (!this.signal.aborted) this.recommendationBusy = false;
    }
  }

  async activateAttention(item: ProjectTodo) {
    if (this.todos.busy) return;
    const interaction = this.conversationSessionStore.chatStore.transcriptInteraction;
    const revision = interaction.beginResultReveal(this.isProjectChat ? "bottom" : undefined);
    // Result navigation must not remain hidden behind a different to-do conversation.
    this.todos.clearFocus();
    const receipt = await this.todos.activateAttention(item);
    if (this.signal.aborted) return;
    if (receipt)
      interaction.completeResultReveal(
        revision,
        receipt.resultPartIds,
        receipt.responseTurnId,
        receipt.resultSource,
      );
    else interaction.cancelResultReveal(revision);
  }

  @child
  get projectChatScrollNavigator(): ProjectChatScrollNavigatorStore {
    return createStore(ProjectChatScrollNavigatorStore, {
      model: this.model,
      history: this.history,
    });
  }

  @child
  get history(): ConversationHistoryStore {
    return createStore(ConversationHistoryStore, { model: this.model });
  }

  /** Voice mode drives this composer exactly as it does a Project Session's. Spoken input is
   * an ordinary submission, so it reaches the chat's queue with the same dedup as typed text. */
  get conversationMode() {
    const workflow = ConversationModeContext.consume(this);
    if (!workflow) return undefined;
    return {
      workflow,
      target: conversationModeTarget({
        sessionId: this.sessionId,
        integration: () => this.model.integration,
        parts: () => this.model.uiParts,
        busy: () => this.model.streaming || this.model.activeTurnIds.length > 0,
        waiting: () =>
          this.conversationSessionStore.chatStore.submitting ||
          // What others sent waits for silence itself.
          this.conversationSessionStore.chatStore.ownQueuedPrompts.length > 0,
        composer: () => this.conversationSessionStore.chatStore,
        // An unmaterialized Cake Chat starts through its own creation path; voice joins after.
        canEnter: () =>
          workflow.isActiveSession(this.sessionId) &&
          !this.props.pendingSessions.isPending(this.sessionId),
      }),
    };
  }

  @child
  get conversationSessionStore(): ConversationSessionStore {
    return createStore(ConversationSessionStore, {
      sessionId: this.sessionId,
      model: this.model,
      operations: this.props.operations,
      sideChatTabs: {
        entries: () =>
          this.sideChatThreads
            .filter(
              (thread) =>
                Boolean(thread.sidecarSessionId) &&
                ["message", "artifact", "session"].includes(thread.anchor.view ?? ""),
            )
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
      startSession: (input) => this.startSession(input),
      ensureSessionActive: () => true,
      composer: {
        createSideChat: (prompt) => this.createSideChat(prompt),
        presentationMode: () => this.presentationMode,
        isDeferredSession: (sessionId) => this.props.pendingSessions.isPending(sessionId),
        editorText: (entryId) =>
          this.model.tree.find((entry) => entry.piId === entryId)?.editorText,
        responseMode: (edit) =>
          ConversationModeContext.consume(this)?.captureResponseMode(this.sessionId, edit) ??
          "text",
      },
      configuration: {
        deferredNewSession: () => this.props.pendingSessions.isPending(this.sessionId),
        effectiveConfiguration: () => this.props.pendingSessions.configuration(this.sessionId),
        setPendingConfiguration: (configuration) =>
          this.props.pendingSessions.conversation(this.sessionId)?.setConfiguration(configuration),
      },
      chat: {
        sendQueuedToSideChat: (sessionId, partId) => this.sendQueuedToSideChat(sessionId, partId),
        contextUsage: true,
        history: this.history,
        projectChatScrollNavigator: this.projectChatScrollNavigator,
        commands: () => this.model.commands,
        openSubject: () => this.todos.openSubject,
        canReplyToTodo: this.isProjectChat
          ? (id) =>
              !!this.todos.value?.items.some((todo) => todo.id === id && todo.state === "open")
          : undefined,
        placeholder: () => {
          const open = this.todos.openSubject;
          if (open) return `Reply about this ${open.kind === "todo" ? "to-do" : "topic"}…`;
          return this.sessionId.startsWith("project-chat:")
            ? "Talk about this project…"
            : "Ask Cake to find or control a task…";
        },
        inputLabel: () =>
          this.sessionId.startsWith("project-chat:") ? "Message Project Chat" : "Message Cake Chat",
        conversationMode: this.conversationMode,
        scheduledMessages: {
          messages: () => this.props.scheduledMessageCatalog.messages,
          cancel: (id) => this.client.scheduledMessages.cancel(id, { signal: this.signal }),
        },
      },
      modelPresets: this.props.modelPresets,
      openModelPresetSettings: this.props.openModelPresetSettings,
    });
  }

  private async startSession(input: ComposerDeliveryInput) {
    const newSession = this.props.pendingSessions.newSessionRequest(this.sessionId);
    if (!newSession) return false;
    await this.client.cakeChats.start(
      {
        sessionId: input.sessionId,
        text: input.text,
        renderUserMessageAsMarkdown: input.renderUserMessageAsMarkdown,
        attachments: input.attachments,
        ...(input.original === undefined ? null : { original: input.original }),
        ...(input.clientId === undefined ? null : { clientId: input.clientId }),
        ...(input.selectedTodoId === undefined ? null : { selectedTodoId: input.selectedTodoId }),
        ...(input.openSubjectId === undefined ? null : { openSubjectId: input.openSubjectId }),
        newSession,
      },
      { signal: this.signal },
    );
    this.props.pendingSessions.markMaterialized(this.sessionId);
    return true;
  }
}
