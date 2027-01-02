import { focusIsFree } from "../lib/focus-is-free";
import { ChatSubjectId, type ChatSubjectView } from "../../contracts/cake-chats/chat-memory";
import { Store, batch, child, createStore, effect as reactiveEffect } from "r-state-tree";
import type { Conversation } from "../models/Conversation";
import { subagentTitle } from "../lib/subagent-title";
import { ToastContext } from "./context/ToastContext";
import { describeError } from "../lib/error-details";
import { linkedMessageTarget } from "../lib/message-navigation";
import {
  conversationNavigationTargetKey,
  type ConversationNavigationTarget,
} from "../lib/conversation-navigation-tree";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import { MessageReferencePreviewStore } from "./MessageReferencePreviewStore";
import { AttachmentReferencePreviewStore } from "./AttachmentReferencePreviewStore";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isProjectChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { isShortLink } from "../../contracts/agent/agent-ids";
import { parseCakeLink, todoLink } from "../../contracts/conversations/cake-link";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import {
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
  parseArtifactRef,
} from "../../contracts/artifacts/artifact-lineage";
import type { AppShellStore, SessionHistoryEntry } from "./AppShellStore";
import type { ArtifactLibraryStore } from "./ArtifactLibraryStore";
import type { ArtifactMenuStore } from "./ArtifactMenuStore";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import type { NewSessionStore } from "./NewSessionStore";
import { ProjectSessionNavigationContext } from "./context/ProjectSessionNavigationContext";
import { ClientContext } from "./context/ClientContext";
import { SessionPresentationContext } from "./context/SessionPresentationContext";
import { CommandPaneContext } from "./context/CommandPaneContext";
import { SessionContinuationContext } from "./context/SessionContinuationContext";
import { ProjectOpenContext } from "./context/ProjectOpenContext";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionLayoutStore } from "./SessionLayoutStore";
import type { DiscussionNavigationStore } from "./DiscussionNavigationStore";
import type { SubagentActivityStore } from "./SubagentActivityStore";
import type { SessionMetadataStore } from "./SessionMetadataStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";
import type { SettingsStore } from "./SettingsStore";
import type { SidebarStore } from "./SidebarStore";
import type { AutomationSessionsStore } from "./AutomationSessionsStore";
import type { AutomationsStore } from "./AutomationsStore";
import type { BrowserHistoryControls } from "./BrowserHistoryStore";
import type {
  AutomationContext,
  AutomationDefinition,
  AutomationId,
  AutomationRun,
} from "../../contracts/automations/automation-data";
import { contextProjectPath } from "../../contracts/automations/automation-data";
import type { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { isCakeChatTodoScope } from "../../contracts/projects/project-todos";

const focusMovedFrom = (element: Element | null) =>
  document.activeElement !== element && !focusIsFree();

/** Window-local navigation policy. Selection, history and layout stay with their existing owners.
 * Async session opening retains the workbench's concurrency policy; this Store adds no persisted state.
 */
export class NavigationStore extends Store<{
  shell: AppShellStore;
  layout: SessionLayoutStore;
  discussionNavigation(): DiscussionNavigationStore;
  activeSecondaryTarget(): ConversationNavigationTarget | undefined;
  registry: SessionRegistryStore;
  catalog: SessionCatalogStore;
  metadata(): SessionMetadataStore;
  sidebar(): SidebarStore;
  cakeChat(): CakeChatCollectionStore;
  newSession(): NewSessionStore;
  settings(): SettingsStore;
  artifacts(): ArtifactLibraryStore;
  artifactMenu(): ArtifactMenuStore;
  automationSessions(): AutomationSessionsStore;
  automations(): AutomationsStore;
  defaultAutomationConfiguration?(): SessionChatConfiguration | undefined;
  /** A browser has one history, its own. */
  browserHistory?: BrowserHistoryControls;
}> {
  /** Shows only this to-do's or topic's conversation, in the Project Chat it was listed in. */
  async showSubject(chatId: string, subject: ChatSubjectView) {
    const { todos, conversationSessionStore } = this.props.cakeChat().registry.load(chatId);
    if (subject.kind === "topic") todos.showTopic(subject);
    else {
      const found = await todos.find(subject.id).catch(() => undefined);
      if (this.signal.aborted) return;
      todos.selectConversation(subject.id, found?.item, found?.scope);
    }
    conversationSessionStore.contextInspectorStore.close();
    WorkspaceNavigatorContext.consume(this)?.uncoverChat();
  }

  /** Continues what is open in a Project Chat in a session of its own, with the unsent draft. */
  continueOpenSubject(chatId: string, subject: { id: string; title: string }) {
    const owner = this.props.cakeChat().registry.find(chatId);
    if (!owner) return;
    const draft = owner.conversationSessionStore.composerStore.draftStore;
    batch(() => {
      const session = this.continueSubject(chatId, subject);
      if (!session) return;
      session.conversationSessionStore.composerStore.draftStore.restore(
        draft.text,
        draft.submissionAttachments,
      );
      draft.clearForSubmit();
      owner.todos.clearFocus();
    });
  }

  continueSubject(chatId: string, subject: { id: string; title: string }) {
    if (!isProjectChatSessionId(chatId)) return undefined;
    const collection = this.props.cakeChat();
    const path = collection.summaries.find((item) => item.sessionId === chatId)?.projectPath;
    if (!path) return undefined;
    const owner = collection.registry.load(chatId);
    const configuration = owner.conversationSessionStore.configurationStore.currentConfiguration;
    const sessionId = crypto.randomUUID();
    const pending = this.props.registry.pendingSessions;
    return batch(() => {
      const session = pending.prepareStaged(path, sessionId);
      pending.linkSubject(sessionId, { chatId, subjectId: ChatSubjectId.make(subject.id) });
      const conversation = pending.conversation(sessionId)!;
      conversation.setName(subject.title);
      if (configuration) conversation.setConfiguration(configuration);
      this.workbench.openSubjectSession(path, sessionId);
      const workspace = WorkspaceNavigatorContext.consume(this)!;
      if (workspace.coversChat) workspace.uncoverChat();
      else workspace.show("my-sessions");
      return session;
    });
  }

  private get workbench() {
    return ProjectSessionNavigationContext.consume(this)!;
  }

  private get presentation() {
    return SessionPresentationContext.consume(this)!;
  }

  private get commands() {
    return CommandPaneContext.consume(this)!;
  }

  @child
  get messageReferencePreview(): MessageReferencePreviewStore {
    return createStore(MessageReferencePreviewStore);
  }

  @child
  get attachmentReferencePreview(): AttachmentReferencePreviewStore {
    return createStore(AttachmentReferencePreviewStore);
  }

  async openSession(sessionId: string, messageId?: string) {
    this.messageReferencePreview.close();
    this.attachmentReferencePreview.close();
    const discussions = this.props.discussionNavigation();
    const discussionTarget = discussions.targetForSession(sessionId);
    if (discussionTarget || isCakeChatSideChatId(sessionId)) {
      if (!discussionTarget) await discussions.openBySessionId(sessionId);
      else await this.openConversationTarget(discussionTarget);
      const chat = discussions.session(sessionId)?.chatStore;
      if (!chat) return false;
      if (!messageId) return true;
      const part = linkedMessageTarget(chat.parts, messageId);
      if (part) {
        chat.transcriptInteraction.navigateToMessage(part.id);
        return true;
      }
      return this.messageReferencePreview.open(sessionId, messageId);
    }
    if (this.props.automationSessions().hasSession(sessionId)) {
      if (!this.openAutomationSession(sessionId)) return false;
      if (!messageId) return true;
      const chat =
        this.props.automationSessions().selectedSession?.conversationSessionStore.chatStore;
      const part = chat && linkedMessageTarget(chat.parts, messageId);
      if (part && chat) {
        chat.transcriptInteraction.navigateToMessage(part.id);
        return true;
      }
      return this.messageReferencePreview.open(sessionId, messageId);
    }
    if (isCakeChatSessionId(sessionId)) {
      await this.openCakeChat(sessionId);
      if (!messageId) return true;
      const chat = this.props.cakeChat().registry.find(sessionId)
        ?.conversationSessionStore.chatStore;
      const part = chat && linkedMessageTarget(chat.parts, messageId);
      if (part && chat) {
        chat.transcriptInteraction.navigateToMessage(part.id);
        return true;
      }
      return this.messageReferencePreview.open(sessionId, messageId);
    }
    const workbench = this.workbench;
    workbench.dismissSecondarySurfaces();
    const opened = await workbench.openSession(sessionId);
    if (opened === false || workbench.activeSessionId !== sessionId) return false;
    const session = this.props.registry.findSession(sessionId);
    if (!session) return false;
    if (!messageId) return true;
    const message = linkedMessageTarget(
      session.conversationSessionStore.chatStore.parts,
      messageId,
    );
    // Original entries hidden by a branch change or Tool Prune remain in Pi.
    // Inspect them without changing the branch or injecting old text into the conversation.
    if (!message) return this.messageReferencePreview.open(sessionId, messageId);
    session.conversationSessionStore.chatStore.transcriptInteraction.navigateToMessage(message.id);
    return true;
  }

  /** Select an existing public conversation destination using its authoritative owner facts. */
  async openConversationTarget(target: ConversationNavigationTarget): Promise<void> {
    const discussions = this.props.discussionNavigation();
    discussions.cancelOpening();
    if (
      target.kind === "side-chat" ||
      (target.kind === "subagent" && discussions.sessionIds.includes(target.sessionId))
    ) {
      await discussions.open(target);
      return;
    }
    if (target.kind === "subagent") {
      await this.openSubagentLink(target.sessionId, target.handleId);
      return;
    }
    const owner =
      this.props.cakeChat().registry.find(target.sessionId) ??
      this.props.registry.findSession(target.sessionId);
    if (owner?.conversationSessionStore.sideChatStore.target)
      owner.conversationSessionStore.sideChatStore.close();
    if (target.kind === "cake-chat") {
      // Whoever chooses the chat wants the chat; only Back returns to its merge queue.
      const chat = this.props.cakeChat().registry.find(target.sessionId);
      if (chat?.mergeQueueShown) chat.showPresentation("normal");
      await this.openCakeChat(target.sessionId);
    } else await this.openSession(target.sessionId);
  }

  /** The conversation being opened from a list, and what had focus when it was chosen. */
  #opening: { target: ConversationNavigationTarget; focusedAtChoice: Element | null } | undefined;

  /** Whether the user moved to another control after choosing this chat, which is still opening. */
  focusMovedWhileOpening(chatId: string) {
    if (!this.#opening) return false;
    const { target, focusedAtChoice } = this.#opening;
    const opens =
      chatId === target.sessionId ||
      (target.kind === "side-chat" && chatId === target.parentSessionId) ||
      (target.kind === "subagent" && chatId === `subagent:${target.handleId}`);
    return opens && focusMovedFrom(focusedAtChoice);
  }

  /** Sessions-row activation reveals Chat, including when reselecting the current row. */
  async openSessionFromNavigator(target: ConversationNavigationTarget) {
    const opening = { target, focusedAtChoice: document.activeElement };
    this.#opening = opening;
    try {
      await this.openFromNavigator(target, opening.focusedAtChoice);
    } finally {
      if (this.#opening === opening) this.#opening = undefined;
    }
  }

  private async openFromNavigator(
    target: ConversationNavigationTarget,
    focusedAtChoice: Element | null,
  ) {
    const navigator = WorkspaceNavigatorContext.consume(this)!;
    navigator.showChat();
    // A narrow window's accessory covers the conversation; reveal the chosen one.
    navigator.uncoverChat();
    await this.openConversationTarget(target);
    // Let the row's native focus and the revealed Chat mount settle before requesting
    // the destination input, not the source's.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (this.signal.aborted || this.props.shell.applicationSurface) return;
    const active = this.props.shell.activeConversation;
    if (!active) return;
    const owner =
      this.props.cakeChat().registry.find(active.sessionId) ??
      this.props.registry.findSession(active.sessionId);
    const conversation = owner?.conversationSessionStore;
    if (!conversation) return;
    const secondary = conversation.sideChatStore.target;
    const primary = target.kind === "cake-chat" || target.kind === "project-session";
    // A superseded/failed open must not reveal or focus a different conversation.
    if (
      primary
        ? active.kind !== target.kind || active.sessionId !== target.sessionId
        : !secondary?.navigationTarget ||
          conversationNavigationTargetKey(secondary.navigationTarget) !==
            conversationNavigationTargetKey(target)
    )
      return;
    // Opening can outlive a subsequent tab choice; do not take it back from the user.
    if (navigator.companionTab !== "chat" || navigator.showingWidget) return;
    // Nor from a control that the user has moved to since.
    if (focusMovedFrom(focusedAtChoice)) return;
    const draft = primary
      ? conversation.composerStore.draftStore
      : secondary?.chatStore?.props.composerDraft?.();
    // Choosing a conversation is not choosing its writing field. Use the same
    // dictation-aware autofocus policy as the destination's initial mount.
    draft?.requestFocus();
  }

  /** Lists the automations of the project at hand, or of all projects in Cake Chat. */
  showAutomations() {
    if (this.props.shell.applicationSurface) this.returnToWorkbench();
    this.props.automations().showList();
    WorkspaceNavigatorContext.consume(this)!.show("automations");
  }

  /** Opens an automation in the tab that lists it, and that tab's chat unless it is at hand. */
  async openAutomation(
    automationId: AutomationId,
    context = this.props
      .automations()
      .catalog.automations.find((automation) => automation.id === automationId)?.context,
  ) {
    const navigator = WorkspaceNavigatorContext.consume(this)!;
    this.leaveAutomationForm();
    if (this.props.shell.applicationSurface) this.returnToWorkbench();
    const projectPath = context && contextProjectPath(context);
    if (context && navigator.projectPath !== undefined && navigator.projectPath !== projectPath) {
      const opened = projectPath
        ? await this.openProjectChat(projectPath)
        : await this.openGlobalChat();
      if (opened === false || this.signal.aborted) return;
    }
    this.props.automations().select(automationId);
    navigator.show("automations");
  }

  /** Uncovers the conversation. What is not saved stays in the form. */
  leaveAutomationForm() {
    if (this.props.shell.surface === "automation-form") this.returnToWorkbench();
  }

  editAutomation(automationId: AutomationId) {
    const { editor } = this.props.automations();
    const opening = editor.keepsChangesTo(automationId) ? undefined : editor.open(automationId);
    this.showAutomationForm();
    return opening;
  }

  private showAutomationForm() {
    this.workbench.dismissSecondarySurfaces();
    this.props.shell.showAutomationForm();
    // A narrow window's list covers the main pane.
    WorkspaceNavigatorContext.consume(this)?.uncoverChat();
  }

  /** Drops what is not saved and returns to where the form was opened. */
  cancelAutomationForm() {
    this.props.automations().editor.close();
    this.leaveAutomationForm();
    const navigator = WorkspaceNavigatorContext.consume(this);
    if (navigator?.coversChat) navigator.show("automations");
  }

  /** Saves the form and shows the automation in its tab. A webhook still needs its secret. */
  async saveAutomation() {
    const { editor } = this.props.automations();
    const saved = await editor.save();
    if (!saved || this.signal.aborted) return;
    this.props.automations().select(saved.id);
    if (saved.definition.trigger._tag === "Webhook") return;
    // The user may have gone elsewhere, or to another form, while it was saved.
    if (this.props.shell.surface === "automation-form" && editor.automation?.id === saved.id)
      await this.openAutomation(saved.id, saved.definition.context);
  }

  /** Goes on with an unsaved one for the same project. Without `context`, with any. */
  createAutomation(context?: AutomationContext) {
    const { editor } = this.props.automations();
    if (!editor.keepsChangesTo(undefined, context)) editor.beginCreate(this.newAutomation(context));
    this.showAutomationForm();
  }

  private newAutomation(context: AutomationContext = { _tag: "Global" }): AutomationDefinition {
    return {
      name: "New automation",
      context,
      trigger: {
        _tag: "Schedule",
        schedule: {
          _tag: "Interval",
          startsAt: new Date(Date.now() + 3600000).toISOString(),
          everySeconds: 86400,
        },
      },
      task: {
        prompt: "",
        configuration: this.props.defaultAutomationConfiguration?.() ?? {
          provider: "",
          modelId: "",
          thinkingLevel: "off",
          fastMode: false,
        },
        attachments: [],
      },
      overlap: "skip",
      completion: "keep-for-review",
    };
  }

  openAutomationSession(sessionId: string) {
    if (!this.props.automationSessions().openSession(sessionId)) return false;
    this.commitAutomationSelection();
    return true;
  }

  openAutomationRun(run: AutomationRun, title?: string) {
    this.props.automationSessions().openRun(run, title);
    this.commitAutomationSelection();
  }

  private commitAutomationSelection() {
    this.props.shell.selectWorkspace("automation-sessions");
    this.props.shell.recordCurrentConversationVisit();
    WorkspaceNavigatorContext.consume(this)?.uncoverChat();
    const session = this.props.automationSessions().selectedSession;
    if (
      session &&
      this.props
        .automationSessions()
        .catalog.unresolvedSessions.some(
          (item) => item.sessionId === session.sessionId && item.unread,
        )
    )
      void session.setUnread(false);
  }

  selectProjectSession(sessionId: string) {
    this.props.layout.showSession(sessionId);
    this.commitProjectSelection();
  }

  showLoadedProjectSession(sessionId: string) {
    this.props.layout.ensureSession(sessionId);
    this.workbench.showLoadedSession(sessionId);
    this.commitProjectSelection();
  }

  restoreStagedSession(projectPath: string) {
    const { pendingSessions } = this.props.registry;
    // Prefer the last visited draft; one older than the retained history is still unsent work.
    const candidates = [
      ...pendingSessions.stagedSessionIds,
      ...this.props.layout.focusedSessionHistory,
    ];
    const sessionId = candidates.findLast((candidateId) => {
      if (pendingSessions.subject(candidateId) || !pendingSessions.isStaged(candidateId))
        return false;
      const session = this.props.registry.findTarget(candidateId);
      if (!session) return false;
      const candidateProjectPath = this.props.catalog.projectPathFor(session.workspacePath);
      return candidateProjectPath === projectPath;
    });
    if (!sessionId) return undefined;
    this.props.layout.restoreFocusedHistorySession(sessionId);
    return sessionId;
  }

  private commitProjectSelection() {
    this.props.shell.selectWorkspace("project-sessions");
    this.props.shell.recordCurrentConversationVisit();
  }

  private sessionLinkRevision = 0;

  /** Where a link leads. Only the backend knows every item, so it looks up short IDs, also those
   * that this window could match: another item may end the same way. */
  async linkTarget(href: string) {
    const full = isShortLink(href)
      ? await ClientContext.consume(this)!.sessionChats.fullLink({ href }, { signal: this.signal })
      : href;
    return parseCakeLink(full);
  }

  /** Opens what the user chose in a window that has no chats of its own. */
  async openLink(href: string) {
    const link = parseCakeLink(href);
    switch (link?.type) {
      case "session":
        return this.openSessionLink(link.sessionId, link.messageId, link.attachmentId);
      case "subagent":
        return this.openSubagentLink(link.parentSessionId, link.handleId, link.messageId);
      case "todo":
        return this.openTodoLink(link.todoId);
      case "artifact": {
        const { lineageId, revision } = parseArtifactRef(link.reference);
        return this.openArtifact(
          this.props.shell.activeConversation?.sessionId,
          lineageId,
          revision,
        );
      }
      case undefined:
        throw new Error("This link opens nothing in Cake.");
    }
  }

  /** Opens either kind of Cake Session addressed by a Markdown session link. */
  async openSessionLink(reference: string, messageId?: string, attachmentId?: string) {
    const revision = ++this.sessionLinkRevision;
    const linked = await this.linkTarget(sessionLink(reference));
    // The user went elsewhere during the lookup.
    if (this.signal.aborted || this.sessionLinkRevision !== revision) return;
    WorkspaceNavigatorContext.consume(this)?.showChatTab();
    const sessionId = linked?.type === "session" ? linked.sessionId : reference;
    const discussions = this.props.discussionNavigation();
    const discussionTarget = discussions.targetForSession(sessionId);
    if (discussionTarget && !attachmentId) {
      await this.openConversationTarget(discussionTarget);
      if (!messageId) return;
      const chat = discussions.session(sessionId)?.chatStore;
      const target = chat && linkedMessageTarget(chat.parts, messageId);
      if (!target) throw new Error("The linked message is unavailable in the side chat");
      chat.transcriptInteraction.navigateToMessage(target.id);
      return;
    }
    if (attachmentId) {
      if (isCakeChatSessionId(sessionId)) await this.openCakeChat(sessionId);
      else if (!(await this.openSession(sessionId)))
        throw new Error("Cake could not open the linked session");
      this.messageReferencePreview.close();
      this.attachmentReferencePreview.close();
      if (!(await this.attachmentReferencePreview.open(sessionId, attachmentId)))
        throw new Error(
          this.attachmentReferencePreview.error ?? "Cake could not open the linked attachment",
        );
      return;
    }
    // Links select the conversation, not the standalone original-message reader.
    // Keep openSession's explicit inspection fallback separate from link navigation.
    // Reset retained presentation before opening so restore cannot reopen its browser/editor.
    const retained =
      this.props.cakeChat().registry.find(sessionId) ?? this.props.registry.findSession(sessionId);
    retained?.showPresentation("normal");
    if (!(await this.openSession(sessionId)))
      throw new Error("Cake could not open the linked session");
    if (this.signal.aborted) return;
    const permanentMessageLink = Boolean(
      messageId && (sessionId === CAKE_CHAT_SESSION_ID || isProjectChatSessionId(sessionId)),
    );
    const stillOpeningLink = () =>
      !this.signal.aborted &&
      this.sessionLinkRevision === revision &&
      this.props.shell.activeConversation?.sessionId === sessionId;
    if (permanentMessageLink && !stillOpeningLink()) return;
    const discussion = this.props.discussionNavigation().session(sessionId);
    if (discussion) {
      if (!messageId) return;
      const target = linkedMessageTarget(discussion.chatStore.parts, messageId);
      if (!target) throw new Error("The linked message is unavailable in the current conversation");
      discussion.chatStore.transcriptInteraction.navigateToMessage(target.id);
      return;
    }
    const cakeChat = this.props.cakeChat().registry.find(sessionId);
    const session = cakeChat ?? this.props.registry.findSession(sessionId);
    session?.showPresentation("normal");
    if (messageId) cakeChat?.todos.clearFocus();
    const conversation =
      session?.conversationSessionStore ??
      this.props.automationSessions().selectedSession?.conversationSessionStore;
    if (conversation?.sideChatStore.target) conversation.sideChatStore.close();
    if (!messageId) return;
    const chat = conversation?.chatStore;
    if (!chat) throw new Error("The linked message is unavailable in the current conversation");
    // A linked Project Session can be selected before its first history preview.
    // Don't declare the to-do's source missing while that transcript is still loading.
    const coldProjectSession =
      !isCakeChatSessionId(sessionId) &&
      !session?.model.sessionFile &&
      !this.workbench.integrationUnavailable(sessionId);
    if (session && (permanentMessageLink || coldProjectSession)) {
      const signal = AbortSignal.any([this.signal, session.signal]);
      const ready = await this.waitForLinkedTranscript(session.model, signal, stillOpeningLink);
      if (!ready || signal.aborted || !stillOpeningLink()) return;
    }
    let target = linkedMessageTarget(chat.parts, messageId);
    // Durable Project Chat projects a recent window, not the full original history.
    // Bring the original into the same transcript instead of opening the standalone reader.
    const history = permanentMessageLink ? chat.history : undefined;
    while (!target && history?.hasMore) {
      if (!stillOpeningLink()) return;
      const advanced = await history.load();
      if (!stillOpeningLink()) return;
      if (!advanced) {
        if (history.error) throw new Error(history.error);
        return; // The transcript or its projection was reset while loading.
      }
      target = linkedMessageTarget(chat.parts, messageId);
    }
    if (!target) throw new Error("The linked message is unavailable in the current conversation");
    chat.transcriptInteraction.navigateToMessage(target.id);
  }

  /** A history preview is enough to address originals; don't wait for model/runtime startup. */
  private waitForLinkedTranscript(
    model: Conversation,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const hasTranscript = () => model.transcriptCurrent;
    if (signal.aborted || !isCurrent()) return Promise.resolve(false);
    if (hasTranscript()) return Promise.resolve(true);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (ready: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        dispose();
        if (signal.aborted || !isCurrent()) resolve(false);
        else if (error !== undefined) reject(new Error(error));
        else resolve(ready);
      };
      const abort = () => finish(false);
      signal.addEventListener("abort", abort, { once: true });
      const dispose = reactiveEffect(() => {
        if (!isCurrent()) queueMicrotask(() => finish(false));
        else if (hasTranscript()) queueMicrotask(() => finish(true));
        else if (model.observationError !== undefined) {
          const error = model.observationError;
          queueMicrotask(() => finish(false, error));
        }
      });
    });
  }

  /** Inspect the public worker in its parent; never navigate to its private Pi session. */
  async openSubagentLink(parentReference: string, handleReference: string, messageId?: string) {
    const revision = ++this.sessionLinkRevision;
    const linked = await this.linkTarget(subagentLink(parentReference, handleReference));
    if (this.signal.aborted || this.sessionLinkRevision !== revision) return;
    const { parentSessionId, handleId } =
      linked?.type === "subagent"
        ? linked
        : { parentSessionId: parentReference, handleId: handleReference };
    const discussions = this.props.discussionNavigation();
    if (discussions.sessionIds.includes(parentSessionId)) {
      this.messageReferencePreview.close();
      this.attachmentReferencePreview.close();
      await discussions.open({ kind: "subagent", sessionId: parentSessionId, handleId });
      if (messageId)
        await this.revealWorkerMessage(
          discussions.subagents.find((workers) => workers.parentSessionId === parentSessionId),
          handleId,
          messageId,
        );
      return;
    }
    const findParent = () =>
      isCakeChatSessionId(parentSessionId)
        ? this.props.cakeChat().registry.find(parentSessionId)
        : this.props.registry.findSession(parentSessionId);
    // A remembered panel would briefly mount before openSessionLink closes it.
    // Close it before selecting the parent so only the requested handle is read.
    // An already focused owner keeps its current Browser/VS Code presentation.
    if (this.props.shell.activeConversation?.sessionId !== parentSessionId) {
      const previousPanel = findParent()?.conversationSessionStore.sideChatStore;
      if (previousPanel?.target) previousPanel.close();
      await this.openSessionLink(parentSessionId);
    }
    const parent = findParent();
    const subagents = parent?.subagentActivityStore;
    if (!parent || !subagents) throw new Error("Cake could not open the subagent's parent");
    await subagents.ready();
    const run = subagents.run(handleId);
    const chatStore = subagents.chatStore(handleId);
    if (!run)
      throw new Error(
        "The linked subagent conversation is unavailable: no retained handle-to-Pi mapping was found. Cake cannot safely infer a private session from a parent report.",
      );
    if (!chatStore) {
      if (messageId)
        throw new Error("The linked message is unavailable in the retained subagent conversation");
      parent.conversationSessionStore.chatStore.transcriptInteraction.navigateToMessage(
        run.anchorPartId,
      );
      return;
    }
    parent.conversationSessionStore.sideChatStore.open({
      key: `subagent:${handleId}`,
      navigationTarget: { kind: "subagent", sessionId: parentSessionId, handleId },
      title: subagentTitle(run),
      currentTitle: () => subagentTitle(subagents.run(handleId) ?? run),
      eyebrow: () => `Subagent · ${subagents.run(handleId)?.status ?? run.status}`,
      model: () => subagents.model(handleId),
      chatStore,
      owned: () => subagents.chatStore(handleId) === chatStore,
    });
    if (messageId) await this.revealWorkerMessage(subagents, handleId, messageId);
  }

  private async revealWorkerMessage(
    owner: SubagentActivityStore | undefined,
    handleId: string,
    messageId: string,
  ) {
    const chat = owner?.chatStore(handleId);
    const target = owner?.resourceContext(handleId);
    const unavailable = "The linked message is unavailable in the retained subagent conversation";
    if (!owner || !chat || !target) throw new Error(unavailable);
    const isCurrent = () => {
      const selected = this.props.activeSecondaryTarget();
      return (
        selected?.kind === "subagent" &&
        selected.sessionId === target.parentSessionId &&
        selected.handleId === target.handleId
      );
    };
    // Wait for the opened reader instead of keeping a worker stream alive after leaving it.
    await owner.transcriptReady(handleId, isCurrent);
    if (!isCurrent()) return;
    const part = linkedMessageTarget(chat.parts, messageId);
    if (!part) throw new Error(unavailable);
    chat.transcriptInteraction.navigateToMessage(part.id);
  }

  /** Explicit global home intent; generic workspace/history switches retain inspection. */
  async openGlobalChat() {
    this.props.discussionNavigation().cancelOpening();
    const home = this.props.cakeChat().registry.load(CAKE_CHAT_SESSION_ID);
    if (home.conversationSessionStore.sideChatStore.target)
      home.conversationSessionStore.sideChatStore.close();
    home.showPresentation("normal");
    return this.openCakeChat(CAKE_CHAT_SESSION_ID);
  }

  /** The list paperclip stages context in the owning chat's main draft, never a side composer. */
  async attachTodoContext(scope: string, id: string, name: string, text: string) {
    try {
      const collection = this.props.cakeChat();
      const active = this.props.shell.activeConversation;
      const global =
        active?.kind === "cake-chat" && active.sessionId === CAKE_CHAT_SESSION_ID
          ? collection.registry.load(CAKE_CHAT_SESSION_ID)
          : undefined;
      const secondary = global?.conversationSessionStore.sideChatStore.target;
      let home =
        isCakeChatTodoScope(scope) && !secondary?.chatStore && !secondary?.navigationTarget
          ? global
          : undefined;
      if (!home) {
        if (isCakeChatTodoScope(scope))
          throw new Error("Global to-dos can only be attached from Global Cake Chat.");
        const chat = collection.projectChat(scope) ?? (await collection.loadedProjectChat(scope));
        if (this.signal.aborted) return;
        if (!chat || !isProjectChatSessionId(chat.sessionId))
          throw new Error("Cake could not find the Project Chat that owns this to-do.");
        home = collection.registry.load(chat.sessionId);
      }

      const switching = this.props.shell.activeConversation?.sessionId !== home.sessionId;
      const sideChat = home.conversationSessionStore.sideChatStore;
      if (switching || sideChat.target) this.props.discussionNavigation().cancelOpening();
      if (sideChat.target) sideChat.close();
      if (!switching && home.presentationMode !== "normal")
        this.workbench.dismissSecondarySurfaces({ preserveEditorContext: true });
      home.showPresentation("normal");
      if (
        switching &&
        (await this.openCakeChat(home.sessionId, { preserveEditorContext: true })) === false
      )
        return;
      if (this.signal.aborted) return;

      // Stage in the explicit destination even if selection changed while opening it.
      home.conversationSessionStore.chatStore.addReplyContext(name, text, id);
      if (this.props.shell.activeConversation?.sessionId === home.sessionId)
        WorkspaceNavigatorContext.consume(this)?.uncoverChat();
    } catch (error) {
      if (this.signal.aborted) return;
      ToastContext.consume(this)?.show({
        tone: "error",
        title: "Could not attach to-do",
        message: describeError(error).message,
      });
    }
  }

  /** Explicit project home intent; does not reset the conversation or its runtime. */
  async openProjectChat(projectPath: string, todoId?: string) {
    try {
      this.props.discussionNavigation().cancelOpening();
      const collection = this.props.cakeChat();
      // Stay synchronous when the catalog already has it; callers order history around this.
      const chat =
        collection.projectChat(projectPath) ?? (await collection.loadedProjectChat(projectPath));
      if (!chat)
        throw new Error(
          "Project Chat is unavailable in the current catalog. Retry after the project list has loaded.",
        );
      const home = collection.registry.load(chat.sessionId);
      if (home.conversationSessionStore.sideChatStore.target)
        home.conversationSessionStore.sideChatStore.close();
      home.showPresentation("normal");
      if (todoId) home.todos.selectConversation(todoId);
      if ((await this.openCakeChat(chat.sessionId)) === false) return false;
      if (todoId && this.props.shell.activeConversation?.sessionId === chat.sessionId)
        WorkspaceNavigatorContext.consume(this)?.uncoverChat();
      return true;
    } catch (error) {
      this.reportChatOpenError(error, "Could not open Project Chat", () =>
        this.openProjectChat(projectPath, todoId),
      );
      return false;
    }
  }

  /** Adds text to the message field of a Project Chat, or of Cake Chat without a project, and opens
   * that chat. The user sends it. */
  async draftInChat(projectPath: string | null, text: string) {
    const collection = this.props.cakeChat();
    let sessionId: string = CAKE_CHAT_SESSION_ID;
    if (projectPath !== null) {
      const chat =
        collection.projectChat(projectPath) ?? (await collection.loadedProjectChat(projectPath));
      if (!chat) throw new Error("Cake could not find the Project Chat of this project.");
      sessionId = chat.sessionId;
    }
    const home = collection.registry.load(sessionId);
    // A message sent while a to-do is open belongs to that to-do.
    home.todos.clearFocus();
    // Before opening, so that the text is there even if the chat fails to open at first.
    const { draftStore } = home.conversationSessionStore.composerStore;
    if (!draftStore.text.includes(text)) draftStore.addText(text);
    WorkspaceNavigatorContext.consume(this)?.uncoverChat();
    if (projectPath === null) await this.openGlobalChat();
    else await this.openProjectChat(projectPath);
  }

  /** Shows a project's merge queue in place of its Project Chat. */
  async openMergeQueue(projectPath: string) {
    // A narrow window's list covers the main pane.
    WorkspaceNavigatorContext.consume(this)?.uncoverChat();
    const opening = this.openProjectChat(projectPath);
    const collection = this.props.cakeChat();
    const chat =
      collection.projectChat(projectPath) ?? (await collection.loadedProjectChat(projectPath));
    // Already with the first frame, so that the chat does not flash.
    if (chat) collection.registry.load(chat.sessionId).showMergeQueue();
    return opening;
  }

  /** A to-do link names no list. It opens where a click on that to-do's row would. */
  async openTodoLink(reference: string) {
    const revision = ++this.sessionLinkRevision;
    const linked = await this.linkTarget(todoLink(reference));
    const todoId = linked?.type === "todo" ? linked.todoId : reference;
    const home = this.props.cakeChat().registry.load(CAKE_CHAT_SESSION_ID);
    const found = await home.todos.find(todoId);
    // The user went elsewhere during the lookup.
    if (this.signal.aborted || this.sessionLinkRevision !== revision) return;
    if (!found) throw new Error("This to-do no longer exists.");
    const { scope, item } = found;
    // Cake Chat shows every list, so its reader stays there.
    if (
      !isCakeChatTodoScope(scope) &&
      this.props.shell.activeConversation?.sessionId !== CAKE_CHAT_SESSION_ID
    ) {
      await this.openProjectChat(scope, todoId);
      return;
    }
    home.todos.selectConversation(todoId, item, scope);
    await this.openGlobalChat();
    WorkspaceNavigatorContext.consume(this)?.uncoverChat();
  }

  private reportChatOpenError(error: unknown, title: string, retry: () => Promise<boolean | void>) {
    if (this.signal.aborted) return;
    const described = describeError(error);
    ToastContext.consume(this)?.show({
      tone: "error",
      title,
      message: described.message,
      details: described.details,
      coalesceKey: "chat-open",
      action: {
        label: "Retry",
        run: async () => {
          await retry();
        },
      },
    });
  }

  /** Direct conversation home, independent of visit history and Session Family ancestry. */
  get sessionChatHome(): { projectPath: string | undefined; sourceSessionId?: string } | undefined {
    const active = this.props.shell.activeConversation;
    if (!active || this.props.shell.applicationSurface) return undefined;
    const secondary = this.props.activeSecondaryTarget();
    if (secondary?.kind === "subagent")
      return {
        projectPath:
          this.props.catalog.find(secondary.sessionId)?.projectPath ??
          this.props.cakeChat().summaries.find((chat) => chat.sessionId === secondary.sessionId)
            ?.projectPath,
        sourceSessionId: secondary.sessionId,
      };
    if (active.kind === "cake-chat") return undefined;
    if (active.kind === "automation-session") {
      const context = this.props.automationSessions().selectedSession?.identity.context;
      return context
        ? { projectPath: context._tag === "Project" ? context.projectPath : undefined }
        : undefined;
    }
    const session = this.props.catalog.find(active.sessionId);
    const loaded = this.props.registry.findTarget(active.sessionId);
    return {
      projectPath:
        session?.projectPath ??
        (loaded ? this.props.catalog.projectPathFor(loaded.workspacePath) : undefined),
    };
  }

  async returnToChatHome() {
    const home = this.sessionChatHome;
    if (!home) return;
    if (home.sourceSessionId && (await this.openImmediateOwner(home.sourceSessionId))) return;
    if (home.projectPath) await this.openProjectChat(home.projectPath);
    else await this.openSessionLink(CAKE_CHAT_SESSION_ID);
  }

  /** One ownership edge per invocation; never substitute a project home for a missing parent. */
  async goUpOneLevel(): Promise<boolean> {
    const active = this.props.shell.activeConversation;
    if (!active) return false;
    const secondary = this.props.activeSecondaryTarget();
    if (secondary?.kind === "side-chat") return this.openImmediateOwner(secondary.parentSessionId);
    // A public worker target names its owner, not its private Pi session.
    if (secondary?.kind === "subagent") return this.openImmediateOwner(secondary.sessionId);
    if (active.kind === "cake-chat") {
      // Global Cake Chat is the root.
      if (!isProjectChatSessionId(active.sessionId)) return false;
      return this.openImmediateOwner(CAKE_CHAT_SESSION_ID);
    }
    if (active.kind === "automation-session") {
      const session = this.props.automationSessions().selectedSession;
      if (session?.sessionId !== active.sessionId) return false;
      const context = session.identity.context;
      return context._tag === "Project"
        ? this.openProjectChat(context.projectPath)
        : this.openImmediateOwner(CAKE_CHAT_SESSION_ID);
    }
    const session = this.props.catalog.find(active.sessionId);
    if (!session) {
      // An unsent new Session is not cataloged yet; its owner is its Project Chat.
      const staged = this.props.registry.pendingSessions.isTemporary(active.sessionId)
        ? this.props.registry.findTarget(active.sessionId)
        : undefined;
      const projectPath = staged && this.props.catalog.projectPathFor(staged.workspacePath);
      return projectPath ? this.openProjectChat(projectPath) : false;
    }
    const parentId = session.familyParentSessionId;
    // Family roots explicitly name themselves as parent in the catalog.
    if (parentId && parentId !== active.sessionId) return this.openImmediateOwner(parentId);
    return this.openProjectChat(session.projectPath);
  }

  private async openImmediateOwner(sessionId: string): Promise<boolean> {
    const discussion = this.props.discussionNavigation().targetForSession(sessionId);
    if (discussion) {
      await this.openConversationTarget(discussion);
      return true;
    }
    if (!isCakeChatSessionId(sessionId) && !this.props.catalog.find(sessionId)) return false;
    // Select header, transcript and composer together, closing any retained secondary target.
    // Session links reuse the existing normal-chat navigation without resetting drafts/history.
    await this.openSessionLink(sessionId);
    return true;
  }

  async createSession(workspacePath: string) {
    this.props.newSession().rememberProject(workspacePath);
    WorkspaceNavigatorContext.consume(this)?.showChatTab();
    await this.workbench.startNewSession(workspacePath);
    const sessionId = this.workbench.activeSessionId;
    if (sessionId && this.props.registry.findSession(sessionId))
      this.selectProjectSession(sessionId);
  }

  async startOneOffChat() {
    this.showEmptyWorkbench();
    await ProjectOpenContext.consume(this)!.startOneOffChat();
  }

  async chooseProject() {
    this.showEmptyWorkbench();
    await ProjectOpenContext.consume(this)!.chooseProject();
  }

  get canGoBack() {
    return (
      (this.props.shell.workspace === "project-sessions" &&
        !this.props.shell.applicationSurface &&
        this.props.layout.historyCursor > 0) ||
      this.props.shell.canGoBack
    );
  }

  get canGoForward() {
    return (
      (this.props.shell.workspace === "project-sessions" &&
        !this.props.shell.applicationSurface &&
        this.props.layout.historyCursor < this.props.layout.history.length - 1) ||
      this.props.shell.canGoForward
    );
  }

  navigateBack() {
    if (this.props.browserHistory) return this.props.browserHistory.back();
    // Traverse focused conversation visits; covered surfaces use window-wide history.
    const traversal =
      this.props.shell.workspace === "project-sessions" &&
      !this.props.shell.applicationSurface &&
      this.props.layout.prepareTraversal(-1);
    if (traversal) {
      this.props.shell.prepareProjectSessionTraversal(traversal.sessionId, -1);
      void this.openProjectHistoryEntry(traversal);
    } else void this.navigateToHistoryEntry(this.props.shell.goBack());
  }

  navigateForward() {
    if (this.props.browserHistory) return this.props.browserHistory.forward();
    const traversal =
      this.props.shell.workspace === "project-sessions" &&
      !this.props.shell.applicationSurface &&
      this.props.layout.prepareTraversal(1);
    if (traversal) {
      this.props.shell.prepareProjectSessionTraversal(traversal.sessionId, 1);
      void this.openProjectHistoryEntry(traversal);
    } else void this.navigateToHistoryEntry(this.props.shell.goForward());
  }

  navigateActiveSession(direction: "next" | "previous") {
    const sidebar = this.props.sidebar();
    const target = sidebar.sessionListStore.adjacentActiveSession(direction);
    if (!target) return;
    if (target.kind === "cake-chat") void this.openCakeChat(target.sessionId);
    else void this.openSession(target.sessionId);
  }

  private async openProjectHistoryEntry(traversal: { sessionId: string; cursor: number }) {
    try {
      await this.navigateToHistoryEntry({
        kind: "project-session",
        sessionId: traversal.sessionId,
      });
    } finally {
      this.props.layout.cancelTraversal(traversal);
    }
  }

  async navigateToHistoryEntry(entry: SessionHistoryEntry | undefined) {
    if (!entry) return;
    try {
      if (entry.kind === "cake-chat") await this.openCakeChat(entry.sessionId);
      else await this.openSession(entry.sessionId);
    } catch (error) {
      if (!this.signal.aborted) this.workbench.setError(error, "Opening session history");
    }
  }

  showWorkbench() {
    const workbench = this.workbench;
    workbench.dismissSecondarySurfaces();
    this.props.shell.selectWorkspace(
      this.props.layout.focusedSessionId ? "project-sessions" : "home",
    );
    this.presentation.restore();
  }

  returnToWorkbench() {
    this.props.shell.returnToConversation();
    this.presentation.restore();
    if (this.props.shell.workspace === "project-sessions") this.workbench.requestComposerFocus();
  }

  dismissTopSecondarySurface() {
    if (this.attachmentReferencePreview.content) {
      this.attachmentReferencePreview.close();
      return;
    }
    if (this.messageReferencePreview.page) {
      this.messageReferencePreview.close();
      return;
    }
    if (this.props.newSession().open) {
      this.props.newSession().close();
      return;
    }
    if (this.commands.tryCancelNavigation()) return;
    if (SessionContinuationContext.consume(this)!.tryCancelPrompt()) return;
    if (this.props.artifactMenu().visible) {
      this.props.artifactMenu().close();
      return;
    }
    if (this.props.shell.surface === "artifact-library" || this.props.shell.surface === "usage") {
      this.returnToWorkbench();
      return;
    }
    if (this.commands.tryClose()) return;
    const sessionId = this.props.layout.focusedSessionId;
    if (sessionId) {
      const panel =
        this.props.registry.findSession(sessionId)?.conversationSessionStore.sideChatStore;
      panel?.target?.changes?.close();
    }
  }

  /** Selects a Cake Chat or Project Chat in its conversation workspace. */
  selectCakeChat(sessionId: string) {
    this.props.cakeChat().layoutFor(sessionId).showSession(sessionId);
    this.commitCakeChatSelection(sessionId);
  }

  private commitCakeChatSelection(sessionId: string) {
    this.props.shell.selectWorkspace(
      isProjectChatSessionId(sessionId) ? "project-sessions" : "cake-chat",
    );
    this.props.shell.recordCurrentConversationVisit();
  }

  async openCakeChat(sessionId?: string, { preserveEditorContext = false } = {}) {
    try {
      if (!sessionId) return this.startCakeChat();
      this.workbench.dismissSecondarySurfaces({ preserveEditorContext });
      const projectChat = isProjectChatSessionId(sessionId);
      if (!projectChat) this.props.shell.selectWorkspace("cake-chat");
      const collection = this.props.cakeChat();
      const opening = collection.openSession(sessionId);
      this.commitCakeChatSelection(sessionId);
      this.presentation.restore();
      // Restore input focus after the row's native focus, which can overwrite a microtask.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (
        this.props.shell.activeConversation?.sessionId === sessionId &&
        !this.props.shell.applicationSurface
      )
        collection.registry
          .find(sessionId)
          ?.conversationSessionStore.composerStore.draftStore.requestFocus();
      await opening;
    } catch (error) {
      this.reportChatOpenError(
        error,
        sessionId && isProjectChatSessionId(sessionId)
          ? "Could not open Project Chat"
          : "Could not open Cake Chat",
        () => this.openCakeChat(sessionId),
      );
      return false;
    }
  }

  async startCakeChat(prompt?: string) {
    this.workbench.dismissSecondarySurfaces();
    this.props.shell.selectWorkspace("cake-chat");
    await this.props.cakeChat().activate(prompt);
    this.commitCakeChatSelection(CAKE_CHAT_SESSION_ID);
    this.presentation.restore();
    this.props
      .cakeChat()
      .registry.find(CAKE_CHAT_SESSION_ID)
      ?.conversationSessionStore.composerStore.draftStore.requestFocus();
  }

  openArtifact(sessionId: string | undefined, lineageId: string, revision?: number) {
    this.commands.dismiss();
    const session = sessionId
      ? (this.props.registry.findSession(sessionId) ??
        this.props.cakeChat().registry.find(sessionId))
      : undefined;
    this.props
      .artifactMenu()
      .open(
        sessionId,
        decodeArtifactLineageId(lineageId),
        revision === undefined ? undefined : decodeArtifactRevisionNumber(revision),
        session?.conversationSessionStore.sideChatStore,
      );
  }

  showArtifactLibrary(sessionId?: string, lineageId?: string, revision?: number) {
    const active = this.props.shell.activeConversation;
    const targetSessionId =
      sessionId ?? (active?.kind === "automation-session" ? undefined : active?.sessionId);
    this.workbench.dismissSecondarySurfaces();
    const artifacts = this.props.artifacts();
    artifacts.open(targetSessionId);
    this.props.shell.showArtifactLibrary();
    if (lineageId)
      void artifacts.detailStore.select(
        decodeArtifactLineageId(lineageId),
        revision === undefined ? undefined : decodeArtifactRevisionNumber(revision),
      );
  }

  showUsage() {
    this.workbench.dismissSecondarySurfaces();
    this.props.shell.showUsage();
  }

  showSettings() {
    this.workbench.dismissSecondarySurfaces();
    this.props.shell.showSettings();
  }

  showModelPresetSettings() {
    const settings = this.props.settings();
    settings.selectPage("models");
    settings.modelPresets.requestSection();
    this.showSettings();
  }

  showEmptyWorkbench() {
    this.workbench.dismissSecondarySurfaces();
    this.props.shell.selectWorkspace("home");
  }
}
