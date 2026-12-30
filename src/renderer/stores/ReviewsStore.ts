import { Store, child, createStore, observable, snapshot, untracked } from "r-state-tree";
import {
  hasSidecarConversation,
  type DiscussionAnchor,
  type DiscussionSessionStartInput,
} from "../../contracts/discussion-sessions/discussion-session-data";
import type { Annotation, ModelPreset } from "../../contracts/conversations/session-contract";
import type { ReviewThread } from "../models/ReviewThread";
import type { RootProjection } from "../models/RootProjection";
import { ClientContext } from "./context/ClientContext";
import { ActiveProjectSessionContext } from "./context/ActiveProjectSessionContext";
import { describeError } from "../lib/error-details";
import { ChatStore } from "./ChatStore";
import { DiscussionSessionStore } from "./DiscussionSessionStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";
import { SideChatDraftSubmissionStore } from "./SideChatDraftSubmissionStore";
import { applyDiscussionThread } from "../reducers/DiscussionReducer";

export interface ReviewsStoreProps {
  sessionRegistry: SessionRegistryStore;
  projection: RootProjection;
  operations: SessionOperationCoordinatorStore;
  modelPresets(): readonly ModelPreset[];
  openModelPresetSettings(): void;
}

/**
 * Discussion Session workflow across the loaded Project Sessions: drafting a
 * new thread, the per-thread conversation Stores, and thread resolution.
 */
export class ReviewsStore extends Store<ReviewsStoreProps> {
  @snapshot private readonly requestedThreadIds: string[] = observable([]);
  activeThreadId: string | undefined;
  draftAnchor: DiscussionAnchor | undefined;
  draftFocusRequestRevision = 0;
  error: string | undefined;
  errorDetails: string | undefined;
  private readonly resolutionRevisions = observable(new Map<string, number>());

  constructor(props: ReviewsStore["props"]) {
    super(props);
    // Requests can be restored before the parent catalog delivers its threads.
    this.effect(() => {
      const threads = this.liveThreads;
      untracked(() => {
        for (const thread of threads) this.ensureConversation(thread);
      });
    });
    this.reaction(
      () => {
        const threadId = this.draftAnchor ? this.draftSubmission.threadId : undefined;
        return threadId
          ? this.discussionSessions.find((session) => session.threadId === threadId)
          : undefined;
      },
      (session) => {
        if (!session) return;
        this.draftSubmission.optimisticMessages.transferTo(
          session.conversationSessionStore.composerStore.deliveryStore.optimisticUserMessages,
        );
        this.selectThread(session.threadId);
        this.cancelDraft();
      },
    );
  }

  get client() {
    return ClientContext.consume(this)!;
  }

  get context() {
    return ActiveProjectSessionContext.consume(this);
  }

  private reportError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }

  get threads() {
    const context = this.context;
    return context ? this.threadsForSession(context.sessionId) : [];
  }

  threadsForSession(sessionId: string) {
    return this.props.sessionRegistry.findTarget(sessionId)
      ? (this.props.projection.findDiscussionCatalog(sessionId)?.threads ?? [])
      : [];
  }

  codeThreadsForSession(sessionId: string) {
    return this.threadsForSession(sessionId).filter((thread) => thread.anchor.view === "file");
  }

  get codeThreads() {
    return this.threads.filter((thread) => thread.anchor.view === "file");
  }
  get openThreads() {
    return this.codeThreads.filter((thread) => thread.status === "open");
  }
  get activeThread() {
    return this.threads.find((thread) => thread.id === this.activeThreadId) ?? this.openThreads[0];
  }
  /** The active parent's model picker; a new thread starts on the parent's model. */
  get configuration() {
    const context = this.context;
    return context ? this.configurationForSession(context.sessionId) : undefined;
  }
  private configurationForSession(sessionId: string) {
    return this.props.sessionRegistry.findSession(sessionId)?.conversationSessionStore
      .configurationStore;
  }
  private get liveThreads(): ReviewThread[] {
    return this.projectDiscussionCatalogs.flatMap((catalog) =>
      catalog.threads.filter(
        (thread) => hasSidecarConversation(thread) && this.requestedThreadIds.includes(thread.id),
      ),
    );
  }
  private get projectDiscussionCatalogs() {
    return this.props.projection.discussionCatalogs.filter(({ sessionId }) =>
      this.props.sessionRegistry.findTarget(sessionId),
    );
  }

  private thread(threadId: string) {
    return this.projectDiscussionCatalogs
      .flatMap((catalog) => catalog.threads)
      .find((thread) => thread.id === threadId);
  }

  /** Requested workflows retain drafts independently of live transcript demand. */
  @child
  get discussionSessions(): DiscussionSessionStore[] {
    return this.liveThreads.flatMap((thread) => {
      const model = this.props.projection.findDiscussionConversation(thread.sidecarSessionId!);
      if (!model) return [];
      return createStore(DiscussionSessionStore, {
        key: thread.id,
        thread,
        model,
        operations: this.props.operations,
        modelPresets: this.props.modelPresets,
        openModelPresetSettings: this.props.openModelPresetSettings,

        setResolved: (resolved) => this.resolveThread(thread.id, resolved),
      });
    });
  }

  private ensureConversation(thread: ReviewThread) {
    if (thread.sidecarSessionId)
      this.props.projection.discussionConversation(
        thread.sidecarSessionId,
        thread.workingDirectory,
      );
  }

  discussionSession(threadId: string) {
    if (!this.requestedThreadIds.includes(threadId)) {
      // Callers also need the child synchronously inside a batch, before effects run.
      const thread = this.thread(threadId);
      if (thread) this.ensureConversation(thread);
      this.requestedThreadIds.push(threadId);
    }
    return this.discussionSessions.find((session) => session.threadId === threadId);
  }

  chatStore(threadId: string) {
    return this.discussionSession(threadId)?.chatStore;
  }

  threadStreaming(threadId: string) {
    const thread = this.thread(threadId);
    const catalog = thread && this.props.projection.findDiscussionCatalog(thread.parentSessionId);
    return (
      catalog?.metadata.find((thread) => thread.id === threadId)?.running ??
      thread?.pending ??
      false
    );
  }

  selectThread(threadId: string) {
    this.activeThreadId = threadId;
  }

  trySelectThread(threadId: string) {
    if (!this.threads.some((thread) => thread.id === threadId)) return false;
    this.selectThread(threadId);
    return true;
  }

  clearActiveThread() {
    this.activeThreadId = undefined;
  }

  prepareDraft(anchor: DiscussionAnchor) {
    this.draftAnchor = anchor;
    this.draftFocusRequestRevision += 1;
  }

  cancelDraft() {
    this.draftAnchor = undefined;
    this.draftFocusRequestRevision += 1;
  }

  @child
  get draftSubmission(): SideChatDraftSubmissionStore {
    return createStore(SideChatDraftSubmissionStore, {
      key: `${this.context?.sessionId}:${this.draftFocusRequestRevision}`,
      create: (text, annotations, clientId) =>
        this.draftAnchor
          ? this.createThread(this.draftAnchor, text, annotations, clientId)
          : Promise.resolve(undefined),
      requestTarget: (threadId) => {
        this.discussionSession(threadId);
      },
      target: (threadId) =>
        this.discussionSessions.find((session) => session.threadId === threadId)
          ?.conversationSessionStore.composerStore.deliveryStore.optimisticUserMessages,
    });
  }

  get annotationDraft() {
    return this.draftSubmission.draft.annotationDraft;
  }

  /** Composer for a code-anchored thread that does not exist yet. */
  @child
  get draftChatStore(): ChatStore {
    return createStore(ChatStore, {
      id: () => "code-review-draft",
      parts: () =>
        this.draftAnchor
          ? [
              {
                id: `code-review-draft:${this.draftFocusRequestRevision}`,
                kind: "text" as const,
                role: "user" as const,
                text: this.draftAnchor.selectedText,
                status: "complete" as const,
              },
              ...this.draftSubmission.parts,
            ]
          : [],
      streaming: () => false,
      submitting: () => this.draftSubmission.submitting,
      composerDraft: () => this.draftSubmission.draft,
      draft: () => this.draftSubmission.draft.text,
      setDraft: (text) => this.draftSubmission.draft.setText(text),
      configuration: () => this.configuration,
      commands: () => [],
      placeholder: () => "Ask Cake about this code…",
      inputLabel: () => "Message code chat",
      focusRequestRevision: () => this.draftFocusRequestRevision,
      canSubmit: (draft) =>
        Boolean(
          this.draftAnchor &&
          !this.draftSubmission.threadId &&
          (draft.trim() || this.annotationDraft.annotations.length),
        ),
      submit: async (_draft, options) => {
        const anchor = this.draftAnchor;
        if (!anchor) return false;
        const submission = this.draftSubmission;
        const threadId = await submission.submit(options?.onSubmitted);
        return Boolean(threadId);
      },
      annotations: () => this.annotationDraft.annotations,
      addAnnotation: (annotation) => this.annotationDraft.add(annotation),
      updateAnnotation: (id, update) => this.annotationDraft.update(id, update),
      removeAnnotation: (id) => this.annotationDraft.remove(id),
      error: () => ({
        message: this.draftSubmission.draft.error ?? this.error,
        details: this.draftSubmission.draft.errorDetails ?? this.errorDetails,
      }),
    });
  }

  async createThread(
    anchor: DiscussionAnchor,
    body: string,
    annotations: readonly Annotation[] = [],
    clientId?: string,
  ) {
    const context = this.context;
    if (!context) return undefined;
    return this.createThreadForSession(context, anchor, body, annotations, false, clientId);
  }

  async createSideChat(context: { sessionId: string; workingDirectory: string }, prompt: string) {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return undefined;
    return this.createThreadForSession(
      context,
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
      trimmedPrompt,
      [],
      true,
    );
  }

  /** Look up the durable comparison, without depending on this window's catalog lifecycle. */
  async findBranchReview(
    context: { sessionId: string; workingDirectory: string },
    revision: string,
  ) {
    const threads = await this.client.discussionSessions.list(
      {
        parentSessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
        semanticRevision: revision,
      },
      { signal: this.signal },
    );
    this.signal.throwIfAborted();
    // Legacy anchors without a revision remain saved, but cannot prove a match.
    const match = threads.find(
      (thread) =>
        thread.sidecarSessionId &&
        thread.anchor.view === "semantic-review" &&
        thread.anchor.semanticTarget === "branch" &&
        thread.anchor.semanticRevision === revision,
    );
    if (!match) return undefined;
    const catalog = this.props.sessionRegistry.findSession(context.sessionId)?.props
      .discussionCatalog;
    if (
      catalog &&
      !catalog.threads.some((thread) => thread.id === match.id && thread.sidecarSessionId)
    )
      applyDiscussionThread(catalog, match);
    return match.id;
  }

  /** Starts a thread on the parent's current model; it then moves on its own. */
  async createThreadForSession(
    context: { sessionId: string; workingDirectory: string },
    anchor: DiscussionAnchor,
    body: string,
    annotations: readonly Annotation[] = [],
    propagateError = false,
    clientId?: string,
  ) {
    if (!body.trim() && annotations.length === 0) return undefined;
    this.clearError();
    const parent = this.props.sessionRegistry.peekSession(context.sessionId)?.model;
    const input: DiscussionSessionStartInput = {
      parentSessionId: context.sessionId,
      workingDirectory: context.workingDirectory,
      anchor,
      text: body.trim(),
      annotations: [...annotations],
      ...(clientId === undefined ? null : { clientId }),
    };
    if (parent?.model)
      Object.assign(input, {
        model: { provider: parent.model.provider, id: parent.model.modelId },
        thinkingLevel: parent.thinkingLevel,
      });
    try {
      const accepted = await this.client.discussionSessions.start(input, { signal: this.signal });
      if (this.signal.aborted) return undefined;
      const catalog = this.props.sessionRegistry.findSession(context.sessionId)?.props
        .discussionCatalog;
      // The start receipt is authoritative too; do not require its catalog event
      // to arrive a second time before observing the newly linked conversation.
      if (
        catalog &&
        !catalog.threads.some(
          (thread) => thread.id === accepted.thread.id && thread.sidecarSessionId,
        )
      )
        applyDiscussionThread(catalog, accepted.thread);
      return accepted.thread.id;
    } catch (error) {
      if (!this.signal.aborted) {
        this.reportError(error);
        if (propagateError) throw error;
      }
      return undefined;
    }
  }

  async resolveThread(threadId: string, resolved = true) {
    const thread = this.thread(threadId);
    const context = thread
      ? { sessionId: thread.parentSessionId, workingDirectory: thread.workingDirectory }
      : this.context;
    if (!context) return false;
    const revision = (this.resolutionRevisions.get(threadId) ?? 0) + 1;
    this.resolutionRevisions.set(threadId, revision);
    this.clearError();
    try {
      await this.client.discussionSessions.setResolved(
        {
          parentSessionId: context.sessionId,
          workingDirectory: context.workingDirectory,
          threadId,
          resolved,
        },
        { signal: this.signal },
      );
      return !this.signal.aborted && this.resolutionRevisions.get(threadId) === revision;
    } catch (error) {
      if (!this.signal.aborted && this.resolutionRevisions.get(threadId) === revision)
        this.reportError(error);
      return false;
    }
  }

  private clearError() {
    this.error = undefined;
    this.errorDetails = undefined;
  }
}
