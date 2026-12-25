import { Store, child, createStore } from "r-state-tree";
import type { ReviewAnchor } from "../../contracts/reviews/review-contract";
import type { Annotation } from "../../contracts/conversations/session-contract";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import type { ChatConfigurationStore } from "./ChatConfigurationStore";
import { ChatStore } from "./ChatStore";
import { SideChatDraftSubmissionStore } from "./SideChatDraftSubmissionStore";
import type { DiscussionSessionStore } from "./DiscussionSessionStore";

/**
 * The Discussion Session workflow that owns a parent's message side chats:
 * Project Sessions use the window's Reviews Store, Cake Chat its own side chats.
 */
export interface MessageSideChatHost {
  readonly configuration: ChatConfigurationStore | undefined;
  readonly error: string | undefined;
  readonly errorDetails: string | undefined;
  chatStore(threadId: string): ChatStore | undefined;
  readonly discussionSessions: DiscussionSessionStore[];
  discussionSession(threadId: string): DiscussionSessionStore | undefined;
  createThread(
    anchor: ReviewAnchor,
    body: string,
    annotations: Annotation[],
    clientId?: string,
  ): Promise<string | undefined>;
}

export interface MessageCommentsStoreProps {
  catalog(sessionId: string): DiscussionCatalog | undefined;
  host(): MessageSideChatHost;
  context(): { sessionId: string } | undefined;
  /** The selection draft became a Discussion Session; its chat can take over. */
  onThreadCreated?(threadId: string): void;
}

export interface MessageSelectionAnchor {
  messageId: string;
  artifactId?: string;
  entryId?: string;
  selectedText: string;
  startOffset: number;
  endOffset: number;
  contextBefore: string;
  contextAfter: string;
}

/** Owns assistant-message annotation creation, replies, and thread visibility. */
export class MessageCommentsStore extends Store<MessageCommentsStoreProps> {
  draftSelection: MessageSelectionAnchor | undefined;
  private sessionDraft = false;
  createdThreadId: string | undefined;
  draftFocusRequestRevision = 0;

  get threads() {
    const context = this.props.context();
    if (!context) return [];
    return (
      this.props
        .catalog(context.sessionId)
        ?.threads.filter((thread) => thread.anchor.view === "message") ?? []
    );
  }

  threadsForMessage(messageId: string) {
    return this.threads.filter((thread) => thread.anchor.messageId === messageId);
  }

  chatStore(threadId: string) {
    return this.props.host().chatStore(threadId);
  }

  prepareDraft(selection: MessageSelectionAnchor) {
    this.draftSelection = selection;
    this.sessionDraft = false;
    this.createdThreadId = undefined;
    this.draftFocusRequestRevision += 1;
  }

  /** A Project Session can discuss its whole conversation without a selection. */
  prepareSessionDraft() {
    this.draftSelection = undefined;
    this.sessionDraft = true;
    this.createdThreadId = undefined;
    this.draftFocusRequestRevision += 1;
  }

  @child
  get draftSubmission(): SideChatDraftSubmissionStore {
    return createStore(SideChatDraftSubmissionStore, {
      key: `${this.props.context()?.sessionId}:${this.draftFocusRequestRevision}`,
      create: (text, annotations, clientId) =>
        this.createThread(this.draftSelection, text, annotations, clientId),
      requestTarget: (threadId) => {
        this.props.host().discussionSession(threadId);
      },
      target: (threadId) =>
        this.props.host().discussionSessions.find((session) => session.threadId === threadId)
          ?.conversationSessionStore.composerStore.deliveryStore.optimisticUserMessages,
    });
  }

  get annotationDraft() {
    return this.draftSubmission.draft.annotationDraft;
  }

  @child
  get draftChatStore(): ChatStore {
    return createStore(ChatStore, {
      key: "message-comment-draft",
      id: () => "message-comment-draft",
      parts: () => {
        const selection = this.draftSelection;
        const pending = this.draftSubmission.parts;
        if (!selection) return pending;
        return [
          {
            id: `selection:${selection.messageId}:${selection.startOffset}:${selection.endOffset}`,
            kind: "text" as const,
            role: "user" as const,
            text: selection.selectedText,
            status: "complete" as const,
          },
          ...pending,
        ];
      },
      streaming: () => false,
      // Once the thread exists its own conversation Store takes over the side
      // chat; the draft only bridges the moment until the catalog lists it.
      submitting: () => this.draftSubmission.submitting || Boolean(this.createdThreadId),
      composerDraft: () => this.draftSubmission.draft,
      draft: () => this.draftSubmission.draft.text,
      setDraft: (text) => this.draftSubmission.draft.setText(text),
      configuration: () => this.props.host().configuration,
      commands: () => [],
      placeholder: () =>
        this.draftSelection?.selectedText
          ? "Ask Cake about this passage…"
          : "Ask Cake about this conversation…",
      inputLabel: () =>
        this.draftSelection?.selectedText ? "Message about selected text" : "Message side chat",
      focusRequestRevision: () => this.draftFocusRequestRevision,
      canSubmit: (draft) =>
        Boolean(
          (this.draftSelection || this.sessionDraft) &&
          !this.createdThreadId &&
          (draft.trim() || this.annotationDraft.annotations.length),
        ),
      submit: async (_draft, options) => {
        if ((!this.draftSelection && !this.sessionDraft) || this.createdThreadId) return false;
        const revision = this.draftFocusRequestRevision;
        const submission = this.draftSubmission;
        const threadId = await submission.submit(options?.onSubmitted);
        if (
          this.signal.aborted ||
          submission.signal.aborted ||
          revision !== this.draftFocusRequestRevision
        )
          return Boolean(threadId);
        this.createdThreadId = threadId;
        if (threadId) {
          this.props.onThreadCreated?.(threadId);
        }
        return Boolean(threadId);
      },
      annotations: () => this.annotationDraft.annotations,
      addAnnotation: (annotation) => this.annotationDraft.add(annotation),
      updateAnnotation: (id, update) => this.annotationDraft.update(id, update),
      removeAnnotation: (id) => this.annotationDraft.remove(id),
      error: () => ({
        message: this.draftSubmission.draft.error ?? this.props.host().error,
        details: this.draftSubmission.draft.errorDetails ?? this.props.host().errorDetails,
      }),
    });
  }

  async createThread(
    selection: MessageSelectionAnchor | undefined,
    body: string,
    annotations: readonly Annotation[] = this.annotationDraft.annotations,
    clientId?: string,
  ) {
    const context = this.props.context();
    if (!context || (!body.trim() && annotations.length === 0)) return undefined;
    if (!selection) {
      return this.props.host().createThread(
        {
          path: `session:${context.sessionId}`,
          view: "session",
          start: { diffLine: 0 },
          end: { diffLine: 0 },
          selectedText: "",
          contextBefore: "",
          contextAfter: "",
          diff: "",
        },
        body,
        annotations.slice(),
        clientId,
      );
    }
    const anchor: ReviewAnchor = {
      path: selection.artifactId
        ? `session:${context.sessionId}/artifact/${selection.artifactId}`
        : `session:${context.sessionId}/message/${selection.messageId}`,
      view: selection.artifactId ? "artifact" : "message",
      start: { diffLine: 0 },
      end: { diffLine: 0 },
      selectedText: selection.selectedText,
      contextBefore: selection.contextBefore,
      contextAfter: selection.contextAfter,
      diff: "",
      startOffset: selection.startOffset,
      endOffset: selection.endOffset,
    };
    if (!selection.artifactId) Object.assign(anchor, { messageId: selection.messageId });
    if (selection.entryId !== undefined) Object.assign(anchor, { entryId: selection.entryId });
    return this.props.host().createThread(anchor, body, annotations.slice(), clientId);
  }
}
