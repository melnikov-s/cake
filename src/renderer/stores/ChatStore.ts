import { restoreOriginal, type OriginalInput } from "../../contracts/conversations/original-input";
import type { WidgetMessage } from "../../contracts/widgets/widget-message";
import type { ProjectChatScrollNavigatorStore } from "./ProjectChatScrollNavigatorStore";
import type { ConversationHistoryStore } from "./ConversationHistoryStore";
import { DraftMoveContext } from "./context/DraftMoveContext";
import type { MessageSubject, OpenSubject } from "./ConversationDeliveryStore";
import type { ComposerDraftStore } from "./ComposerDraftStore";
import type { CaptureDestination } from "../../contracts/desktop/screen-capture-data";
import { CaptureDestinationPickerStore } from "./CaptureDestinationPickerStore";
import { SentMessageContext } from "./context/SentMessageContext";
import { SessionReferenceContext } from "./context/SessionReferenceContext";
import type { ComposerInputElement } from "../lib/composer-input-element";
import { splitComposerReferences } from "../../contracts/conversations/composer-references";
import { ClientContext } from "./context/ClientContext";
import type { SubmitProblem } from "./SubmitProblem";
import type { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { child, computed, createStore, observable, snapshot, Store } from "r-state-tree";
import { ChatPresentationContext } from "./context/ChatPresentationContext";
import { DictationContext } from "./context/DictationContext";
import type { DictationSubmission } from "./DictationStore";
import { MessageReferencePreviewStore } from "./MessageReferencePreviewStore";
import { incomingMessageReferences } from "../lib/incoming-message-references";
import { FileViewerStore, type OpenedFile } from "./FileViewerStore";
import { visibleTranscriptParts } from "../lib/visible-transcript-parts";
import { messageReplyContext } from "../lib/message-reply-context";
import { hasAnswerTag, readAnswerTags, type MessageAnswers } from "../../utils/message-answers";
import {
  messageReplyAttachmentName,
  messageReplyQuote,
} from "../../contracts/conversations/task-input";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { messageReferencesInText } from "../../contracts/conversations/message-reference-forwarding";
import { sessionNotificationEntries } from "../../contracts/cake-chats/session-digest-reminder";
import { SessionUpdateEntryStore } from "./SessionUpdateEntryStore";
import { shouldRenderMarkdown } from "../../utils/markdown";
import type { ConversationModeStore, ConversationModeTarget } from "./ConversationModeStore";
import type {
  Annotation,
  Attachment,
  FileSuggestion,
  ConversationSnapshot,
  UiPart,
} from "../../contracts/conversations/session-contract";
import type { ChatConfigurationStore } from "./ChatConfigurationStore";
import {
  ScheduledMessageInteractionStore,
  type ScheduledMessageCapabilities,
} from "./ScheduledMessageInteractionStore";
import {
  EphemeralInstructionStore,
  type EphemeralInstructionCapabilities,
} from "./EphemeralInstructionStore";
import type { ScheduleMessageStore } from "./ScheduleMessageStore";
import { PromptCacheStore } from "./PromptCacheStore";
import { SharedRunPromptStore } from "./SharedRunPromptStore";
import { senderLabels } from "../../contracts/conversations/message-sender";
import {
  arrangeConversation,
  type BackgroundWork,
  type ConversationRow,
} from "../../utils/agent-activity";
import type { ContextInspectorStore } from "./ContextInspectorStore";
import type { TranscriptAttachmentImagesStore } from "./TranscriptAttachmentImagesStore";
import {
  TranscriptInteractionStore,
  type TranscriptScrollPosition,
  type UserMessagePresentationCapabilities,
} from "./TranscriptInteractionStore";
import {
  WorkLogPresentationStore,
  type WorkLogPresentationCapabilities,
} from "./WorkLogPresentationStore";

export interface QueuedPrompt {
  id: string;
  itemId?: string;
  turnId?: string;
  command?: string;
  text: string;
  attachments: Attachment[];
  original?: OriginalInput;
  /** The user sent it from a widget, which wrote the text. */
  widgetMessage?: WidgetMessage;
  renderUserMessageAsMarkdown: boolean;
  /** Admission previews cannot be delivered, reordered, or edited yet. */
  pending?: boolean;
  /** Waiting for optional cleanup; can still be canceled locally. */
  processing?: boolean;
  /** Still on this device, because the connection is gone. */
  unsent?: "waiting" | "taking-back";
  state: "queued" | "steering";
  source?: Extract<UiPart, { kind: "text" }>["crossSession"];
  /** Typed authorship for the read-only queue indicator; never inferred from text/editability. */
  provenance?: "agent" | "attention" | "automatic";
  scheduled?: Extract<UiPart, { kind: "text" }>["scheduled"];
  /** Cake admitted it for someone else (a worker report, batched updates, an opened attention
   * item, Workboard entries). */
  automatic?: boolean;
  /** Another session, a worker or Cake sent it, so it waits in the list of background activity and not in the queue. */
  incoming?: boolean;
  /** Whether the prompt text can be pulled back into the composer; runtime-held prompts cannot. */
  editable?: boolean;
}

/** Stays the same when a message changes lanes, unlike its ID. */
const queuedInputKey = (entry: QueuedPrompt) => entry.itemId ?? entry.turnId ?? entry.text;

export interface ChatStoreProps {
  projectChatScrollNavigator?: ProjectChatScrollNavigatorStore;
  /** Live projection demand owned by the actual transcript consumer. */
  retainTranscript?(): () => void;
  /** Tells that the composer is on screen, until the returned function is called. */
  retainComposer?(): () => void;
  /** Optional disk-history workflow, shared by every chat surface. */
  history?: {
    readonly hasMore: boolean;
    readonly awaitingInitialPage?: boolean;
    readonly initialPageError?: string;
    readonly nextCursor?: string;
    readAhead?: ConversationHistoryStore["readAhead"];
    readFiles?: ConversationHistoryStore["readFiles"];
    readonly loading: boolean;
    readonly error?: string;
    load(): Promise<boolean>;
    retain?(): () => void;
  };
  id(): string;
  parts(): UiPart[];
  /** Display pixels for vaulted image inputs; surfaces without it show reference links only. */
  attachmentImages?(): TranscriptAttachmentImagesStore;
  streaming(): boolean;
  submitting(): boolean;
  /** The agent has a turn to do, also before it answers. */
  turnActive?(): boolean;
  /** A send has waited long enough that the person may want to cancel it. */
  sendStalled?(): boolean;
  cancelStalledSend?(): void;
  /** Returns a message to the composer, unless Cake already has it. */
  takeBackMessage?(id: string): void;
  stoppable?(): boolean;
  /** Its task goes on in a command or agent that the last turn left running. */
  waitsForBackground?(): boolean;
  configuration(): ChatConfigurationStore | undefined;
  commands(): ConversationSnapshot["commands"];
  placeholder(): string;
  inputLabel(): string;
  composerDraft?(): ComposerDraftStore;
  draft?(): string;
  setDraft?(value: string): void;
  canSubmit(draft: string, unselected?: boolean): boolean;
  submitProblem?(): SubmitProblem | undefined;
  /** Permanent chats only: the to-do or topic shown in place of all messages. */
  openSubject?(): OpenSubject | undefined;
  submit(
    draft: string,
    options?: {
      renderUserMessageAsMarkdown?: boolean;
      steer?: boolean;
      /** The Store consumed and projected this input, before asynchronous delivery. */
      onSubmitted?(): void;
      skipPausedQueue?: boolean;
      postProcessPrompt?: boolean;
      subject?: MessageSubject;
      unselected?: boolean;
    },
  ): Promise<boolean | void | { turnId: string }>;
  sendQueuedToSideChat?(id: string): Promise<void>;
  userMessagePresentation?: UserMessagePresentationCapabilities;
  editLastUserMessage?(entryId: string): boolean | undefined;
  editingMessage?(): boolean;
  /** Throws only the backend's refusal to end other people's work; see SharedRunPromptStore. */
  abort?(confirmSharedRun?: string): Promise<void>;
  /** Whether the run ends after its current step; undefined if the agent can't do that. */
  stopsAfterStep?(): boolean | undefined;
  /** Refuses like `abort`. */
  stopAfterStep?(stop: boolean, confirmSharedRun?: string): Promise<void>;
  attachments?(): Attachment[];
  addPastedImages?(files: readonly File[]): Promise<void>;
  /** Explains why pasted images were refused by the active model. */
  rejectImages?(): void;
  addPastedText?(text: string): void;
  addReplyContext?(name: string, text: string, todoId?: string): void;
  removeAttachment?(index: number): void;
  annotations?(): readonly Annotation[];
  addAnnotation?(annotation: Omit<Annotation, "id">): void | boolean;
  updateAnnotation?(id: string, update: Partial<Omit<Annotation, "id">>): void;
  removeAnnotation?(id: string): void;
  /** Sends one annotation as its own message and leaves the draft alone. */
  sendAnnotation?(annotation: Omit<Annotation, "id">, subject?: MessageSubject): void;
  suggestFiles?(prefix: string): Promise<ReadonlyArray<FileSuggestion>>;
  focusRequestRevision?(): number;
  focusRequestIsExplicit?(): boolean;
  usage?(): ConversationSnapshot["usage"];
  contextInspector?: ContextInspectorStore;
  estimatedContextUsage?: boolean;
  promptCacheModel?(): { provider: string; modelId: string } | undefined;
  queuedPrompts?(): readonly QueuedPrompt[];
  queuePaused?(): boolean;
  setQueuePaused?(paused: boolean): Promise<void>;
  steerQueuedPrompt?(id: string): void | boolean | Promise<void | boolean>;
  /** Ends the current run too, so it refuses like `abort`. */
  stopAndSendQueuedPrompt?(id: string, confirmSharedRun?: string): void | Promise<void>;
  reorderQueuedPrompt?(id: string, position: number): void | Promise<void>;
  editQueuedPrompt?(id: string, text: string): Promise<boolean>;
  removeQueuedPrompt?(id: string): void;
  withdrawQueuedPrompt?(entry: QueuedPrompt): Promise<void>;
  scheduledMessages?: ScheduledMessageCapabilities;
  ephemeralInstructions?: EphemeralInstructionCapabilities;
  scheduleMessage?: ScheduleMessageStore;
  composerVisible?(): boolean;
  /**
   * Whether the composer toolbar offers the model picker. A surface pinned to
   * one model hides it while keeping the
   * configuration Store for its own commands.
   */
  modelPickerVisible?(): boolean;
  hideThinking?(): boolean;
  error?(): { message?: string; details?: string; title?: string };
  /** Until the first messages arrive. Absent where they are there from the start. */
  opening?: {
    readonly messagesLoading: boolean;
    readonly openingFailed: boolean;
    retryOpening(): void;
  };
  workLogPresentation?: WorkLogPresentationCapabilities;
  /** Project-only capability. Shared Chat renders controls; this Store does not own voice state. */
  conversationMode?: {
    readonly workflow: ConversationModeStore;
    readonly target: ConversationModeTarget;
  };
}

export type { TranscriptScrollPosition };

interface EnterContinuation {
  generation: number;
  turnId?: string;
  requested: number;
  completed: number;
}

/** Common state and behavior contract for every Cake conversation surface. */
export class ChatStore extends Store<ChatStoreProps> {
  retainTranscript() {
    return this.props.retainTranscript?.();
  }

  retainComposer() {
    return this.props.retainComposer?.();
  }

  private localInputHistoryRevision = 0;
  private enterContinuation: EnterContinuation | undefined;
  private enterContinuationGeneration = 0;
  private advancingEnterContinuation = false;
  /** Messages from others whose steer command is still running. */
  private steeringIncoming: readonly QueuedPrompt[] = [];
  private enterContinuationError: string | undefined;
  /** Empty Enter escalates the user's own latest message, never whatever heads the queue. */
  private lastComposerTurnId: string | undefined;

  constructor(props: ChatStore["props"]) {
    super(props);
    this.effect(() => {
      const continuation = this.enterContinuation;
      if (
        !continuation?.turnId ||
        this.advancingEnterContinuation ||
        this.submittingLocally ||
        !this.canContinueSentMessage
      )
        return;
      const queued = this.composerQueueTarget(continuation.turnId);
      // Admission and lane changes can precede their queue projection. Missing means
      // wait, never select another input. A consumed input therefore cannot be escalated.
      if (!queued) return;
      if (
        continuation.requested > continuation.completed &&
        (continuation.completed === 0 || queued.state === "steering")
      )
        void this.advanceEnterContinuation(continuation, queued);
    });
  }

  get hasEnterContinuation() {
    return this.enterContinuation !== undefined;
  }

  get canContinueSentMessage() {
    return (
      this.canSteerQueuedPrompt &&
      !this.hasPendingDictation &&
      this.dictationSubmissionStatus !== "pending" &&
      this.pendingImagePastes === 0 &&
      (this.submittingLocally || this.composerIsEmpty())
    );
  }

  beginEnterContinuation() {
    const generation = ++this.enterContinuationGeneration;
    this.enterContinuationError = undefined;
    this.enterContinuation = { generation, requested: 0, completed: 0 };
    return generation;
  }

  cancelEnterContinuation() {
    if (!this.enterContinuation) return;
    this.enterContinuationGeneration += 1;
    this.enterContinuation = undefined;
  }

  continueSentMessage() {
    const continuation = this.enterContinuation;
    if (continuation)
      this.enterContinuation = {
        ...continuation,
        requested: Math.min(2, continuation.requested + 1),
      };
  }

  private async advanceEnterContinuation(continuation: EnterContinuation, queued: QueuedPrompt) {
    this.advancingEnterContinuation = true;
    try {
      if (continuation.completed === 0) {
        if (queued.state === "queued") {
          if (!this.canSteerQueuedPrompt || (await this.steerQueuedPrompt(queued.id)) === false) {
            this.finishEnterContinuation(continuation);
            return;
          }
        }
        const current = this.enterContinuation;
        if (current?.generation === continuation.generation)
          this.enterContinuation = { ...current, completed: 1 };
      } else {
        this.finishEnterContinuation(continuation);
        if (this.canStopAndSendQueuedPrompt) await this.stopAndSendQueuedPrompt(queued.id);
      }
    } catch (error) {
      this.enterContinuationError = error instanceof Error ? error.message : String(error);
      this.finishEnterContinuation(continuation);
    } finally {
      this.advancingEnterContinuation = false;
    }
  }
  private finishEnterContinuation(continuation: EnterContinuation) {
    if (this.lastComposerTurnId === continuation.turnId) this.lastComposerTurnId = undefined;
    if (this.enterContinuation?.generation === continuation.generation)
      this.cancelEnterContinuation();
  }

  get projectChatScrollNavigator() {
    return this.props.projectChatScrollNavigator;
  }
  get history() {
    return this.props.history;
  }
  get conversationMode() {
    return this.props.conversationMode;
  }
  @snapshot private localDraft = "";
  submittingLocally = false;
  /** The transcript footer notice the user closed; outlives transcript remounts. */
  dismissedFooterNotice: string | undefined;
  private draftRevision = 0;
  private pendingImagePastes = 0;

  /** An image in the chat beside a full-screen file can open over it, so there can be several. */
  private readonly openedFiles = observable<OpenedFile[]>([]);

  openFile(opened: OpenedFile) {
    this.openedFiles.push(opened);
    return () => {
      const index = this.openedFiles.findIndex(({ id }) => id === opened.id);
      if (index >= 0) this.openedFiles.splice(index, 1);
    };
  }

  @child
  get fileViewers(): FileViewerStore[] {
    return this.openedFiles.map((opened) => {
      // Messages that the chat shows after a jump have a gap on either side.
      const jumped = this.projectChatScrollNavigator?.window;
      return createStore(FileViewerStore, {
        key: opened.id,
        opened,
        parts: () => this.transcriptParts,
        cursors: opened.parts
          ? {}
          : jumped
            ? { previous: jumped.cursor, next: jumped.newerCursor }
            : { previous: this.history?.nextCursor },
        read: this.history?.readFiles?.bind(this.history),
      });
    });
  }

  // Source presentation belongs to the transcript, not an assistant's choice to call
  // messages.present. Discover exact identities only; bodies stay lazy in each preview.
  @child
  get messageSources(): MessageReferencePreviewStore[] {
    const incoming = incomingMessageReferences(this.parts);
    return this.parts.flatMap((part) => {
      const references =
        part.kind === "tool" && part.messageReference
          ? [part.messageReference]
          : part.kind === "text" &&
              ((part.role === "assistant" && part.status !== "streaming") ||
                part.subagentReport ||
                part.crossSession ||
                part.agentSource)
            ? [
                ...new Set([
                  ...(part.crossSession?.sourceMessageRef
                    ? [part.crossSession.sourceMessageRef]
                    : []),
                  ...(part.agentSource ? messageReferencesInText(part.agentSource.href) : []),
                  ...messageReferencesInText(part.text),
                ]),
              ]
            : [];
      return references
        .filter(
          (reference) =>
            (part.kind === "text" &&
              (part.crossSession || part.subagentReport || part.agentSource)) ||
            !incoming.has(reference),
        )
        .map((reference) =>
          createStore(MessageReferencePreviewStore, {
            key: part.id + reference,
            partId: part.id,
            reference,
          }),
        );
    });
  }

  @child
  get sessionUpdates(): SessionUpdateEntryStore[] {
    return this.parts.flatMap((part) =>
      part.kind === "context"
        ? sessionNotificationEntries(part.text).map((entry) =>
            createStore(SessionUpdateEntryStore, {
              key: part.id + entry.key,
              partId: part.id,
              entry,
            }),
          )
        : [],
    );
  }

  @child
  get transcriptInteraction(): TranscriptInteractionStore {
    return createStore(TranscriptInteractionStore, {
      // Selection must use the same visible projection as the transcript, not queued inputs.
      parts: () => this.transcriptParts,
      loading: () => this.loading,
      startsExchange: (partId) => this.arrangement.starts.has(partId),
      inBackground: (partId) => this.backgroundPartIds.has(partId),
      openBackgroundWork: (partId) => this.openBackgroundWork(partId),
      userMessagePresentation: this.props.userMessagePresentation,
    });
  }

  @child
  get workLogPresentation(): WorkLogPresentationStore {
    return createStore(WorkLogPresentationStore, {
      parts: this.props.parts,
      presentation: this.props.workLogPresentation,
    });
  }

  get scheduleMessage() {
    return this.props.scheduleMessage;
  }

  @child
  get scheduledMessageInteraction(): ScheduledMessageInteractionStore {
    return createStore(ScheduledMessageInteractionStore, {
      capabilities: this.props.scheduledMessages,
    });
  }

  @child
  get ephemeralInstructions(): EphemeralInstructionStore {
    return createStore(EphemeralInstructionStore, {
      capabilities: this.props.ephemeralInstructions,
    });
  }

  @child
  get sharedRunPrompt(): SharedRunPromptStore {
    return createStore(SharedRunPromptStore, { stoppable: () => this.canStop });
  }

  @child
  get promptCache(): PromptCacheStore {
    return createStore(PromptCacheStore, {
      parts: this.props.parts,
      model: () => this.props.promptCacheModel?.(),
      reported: () => this.usage?.cache,
    });
  }

  get id() {
    return this.props.id();
  }
  get attachmentImages() {
    return this.props.attachmentImages?.();
  }
  get draft() {
    return this.props.draft?.() ?? this.localDraft;
  }
  @computed
  get parts() {
    return visibleTranscriptParts(this.props.parts());
  }
  @computed
  get transcriptParts() {
    const historical = this.projectChatScrollNavigator?.window;
    return historical ? visibleTranscriptParts(historical.parts) : this.parts;
  }
  @computed
  private get arrangement() {
    return arrangeConversation(this.transcriptParts, this.id);
  }
  /** What the transcript shows: messages and work, with background work in rows of its own. */
  get conversationRows(): readonly ConversationRow[] {
    return this.arrangement.rows;
  }
  /** The transcript without its background work. */
  @computed
  get conversationParts(): UiPart[] {
    return this.conversationRows.filter((row) => row.kind !== "background-work");
  }
  /** Everything in the rows of background work, also what a mixed digest shows in the chat too. */
  @computed
  get backgroundParts(): readonly UiPart[] {
    return this.conversationRows.flatMap((row) =>
      row.kind === "background-work" ? row.parts : [],
    );
  }
  /** The background work that the agent does now, while nothing else in the chat says so. */
  get runningBackgroundWork(): BackgroundWork | undefined {
    const active = this.streaming || (this.props.turnActive?.() ?? false);
    return active && !this.projectChatScrollNavigator?.window ? this.arrangement.newest : undefined;
  }
  /** Parts that only a row of background work shows. */
  @computed
  private get backgroundPartIds(): ReadonlySet<string> {
    const shown = new Set(this.conversationParts.map((part) => part.id));
    return new Set(this.backgroundParts.flatMap(({ id }) => (shown.has(id) ? [] : [id])));
  }
  /** Opens the background work around a linked message, and that message in it. */
  private openBackgroundWork(partId: string) {
    if (!this.backgroundPartIds.has(partId)) return;
    for (const row of this.conversationRows) {
      if (row.kind !== "background-work") continue;
      const part = row.parts.find(({ id }) => id === partId);
      if (!part) continue;
      for (const source of this.messageSources)
        if (source.props.partId === partId && !source.expanded) source.toggle();
      this.transcriptInteraction.openWork(row, part.kind === "text" ? part : undefined);
      return;
    }
  }
  /** What to call each person in this conversation, telling apart those who share a name. */
  @computed
  get senderLabel() {
    return senderLabels(
      this.transcriptParts.flatMap((part) =>
        part.kind === "text" && part.sender ? [part.sender] : [],
      ),
    );
  }
  get streaming() {
    return this.props.streaming();
  }
  get submitting() {
    return this.submittingLocally || this.props.submitting();
  }
  get sendStalled() {
    return this.props.sendStalled?.() ?? false;
  }
  takeBackMessage(partId: string) {
    this.props.takeBackMessage?.(partId.replace(/^optimistic-user-/, ""));
  }

  cancelStalledSend() {
    this.props.cancelStalledSend?.();
  }
  get loading() {
    return this.streaming || this.submitting;
  }
  get liveWorkPossible() {
    return this.loading || (this.props.stoppable?.() ?? false);
  }
  get configuration() {
    return this.props.configuration();
  }
  get commands() {
    return this.props.commands();
  }
  get placeholder() {
    return this.props.placeholder();
  }
  get inputLabel() {
    return this.props.inputLabel();
  }
  get canSubmit() {
    return this.canSubmitValue();
  }
  /** Why the written message cannot be sent, unless the window already shows it. */
  get submitProblem() {
    const problem = this.props.submitProblem?.();
    return problem?.shown || this.composerIsEmpty() ? undefined : problem;
  }
  canSubmitValue(value = this.draft) {
    return !this.submittingLocally && this.pendingImagePastes === 0 && this.props.canSubmit(value);
  }
  get editingMessage() {
    return this.props.editingMessage?.() ?? false;
  }
  get canEditLastUserMessage() {
    return Boolean(this.props.editLastUserMessage) && !this.liveWorkPossible && this.nativeControls;
  }
  @computed
  get lastEditableUserEntryId() {
    const part = this.parts.findLast(
      (candidate) =>
        !candidate.originalHistory &&
        ((candidate.kind === "text" && candidate.role === "user" && !candidate.subagentReport) ||
          candidate.kind === "skill") &&
        Boolean(candidate.entryId),
    );
    return part?.kind === "text" || part?.kind === "skill" ? part.entryId : undefined;
  }
  get canAbort() {
    return Boolean(this.props.abort);
  }
  get canStop() {
    return this.canAbort && (this.liveWorkPossible || this.waitsForBackground);
  }
  get canStopAfterStep() {
    return (
      this.canStop &&
      Boolean(this.props.stopAfterStep) &&
      this.props.stopsAfterStep?.() !== undefined
    );
  }
  get stopsAfterStep() {
    return this.canStopAfterStep && this.props.stopsAfterStep?.() === true;
  }
  get waitsForBackground() {
    return !this.loading && (this.props.waitsForBackground?.() ?? false);
  }
  get canPasteText() {
    return this.configuration?.supportsAttachments !== false && Boolean(this.props.addPastedText);
  }
  addPastedText(text: string) {
    this.props.addPastedText?.(text);
  }

  addReplyContext(name: string, text: string, todoId?: string) {
    this.props.addReplyContext?.(name, text, todoId);
  }

  replyToMessage(entryId: string) {
    const quoted = this.parts.flatMap((part) =>
      part.kind === "text" && part.entryId === entryId ? [part] : [],
    );
    this.addReplyContext(
      messageReplyAttachmentName,
      messageReplyQuote(entryId, quoted.map((part) => readAnswerTags(part.text).text).join("\n\n")),
      quoted.find((part) => part.taskTodoId)?.taskTodoId ?? undefined,
    );
  }

  /** The answers an agent's message offers, on its last text. An annotation on the message with
   * other words than an answer has replied to it, which ends the offer. */
  answersFor(part: Extract<UiPart, { kind: "text" }>) {
    if (!part.entryId || part.status === "streaming" || !this.canAnnotate) return;
    const offered = this.offeredAnswers.get(part.entryId);
    if (!offered || offered.partId !== part.id) return;
    const sent: Record<string, string[]> = JSON.parse(this.sentComments);
    const comments = sent[part.entryId] ?? [];
    const { labels } = offered.answers;
    if (comments.some((comment) => !labels.includes(comment))) return;
    return { labels, chosen: comments[0], disabled: Boolean(this.props.submitProblem?.()) };
  }

  /** The offered answer that a sent message consists of. */
  chosenAnswer(annotations: readonly Annotation[]) {
    const [annotation] = annotations;
    if (annotations.length !== 1 || !annotation?.entryId || !annotation.comment) return;
    return this.offeredAnswers.get(annotation.entryId)?.answers.labels.includes(annotation.comment)
      ? { entryId: annotation.entryId, question: annotation.selectedText, text: annotation.comment }
      : undefined;
  }

  /** Sends an offered answer like an annotation on the question. */
  answer(part: Extract<UiPart, { kind: "text" }>, label: string) {
    const offered = this.answersFor(part);
    if (!offered || offered.disabled || offered.chosen || !part.entryId) return;
    const question = this.offeredAnswers.get(part.entryId)?.answers.question;
    if (!question) return;
    this.transcriptInteraction.noteSentMessage();
    SentMessageContext.consume(this)?.(this.id, "answer");
    const open = this.props.openSubject?.();
    this.props.sendAnnotation?.(
      { messageId: part.id, entryId: part.entryId, ...question, comment: label },
      open && { open },
    );
  }

  /** The text of each finished message with answer tags. A string, because an equal one does not
   * render the settled messages again for every streamed token. */
  @computed
  private get taggedMessages(): string {
    const messages = new Map<string, { partId: string; texts: string[]; streaming: boolean }>();
    for (const part of this.transcriptParts) {
      if (
        part.kind !== "text" ||
        part.role !== "assistant" ||
        !part.entryId ||
        part.crossSession ||
        part.agentSource ||
        part.subagentReport
      )
        continue;
      const message = messages.get(part.entryId);
      messages.set(part.entryId, {
        partId: part.id,
        texts: [...(message?.texts ?? []), part.text],
        streaming: part.status === "streaming" || Boolean(message?.streaming),
      });
    }
    return JSON.stringify(
      [...messages].flatMap(([entryId, { partId, texts, streaming }]) =>
        !streaming && texts.some(hasAnswerTag) ? [[entryId, partId, texts.join("\n\n")]] : [],
      ),
    );
  }

  @computed
  private get offeredAnswers(): ReadonlyMap<string, { partId: string; answers: MessageAnswers }> {
    const messages: [entryId: string, partId: string, text: string][] = JSON.parse(
      this.taggedMessages,
    );
    return new Map(
      messages.flatMap(([entryId, partId, text]) => {
        const { answers } = readAnswerTags(text);
        return answers ? [[entryId, { partId, answers }]] : [];
      }),
    );
  }

  /** Comments of the sent annotations by message. A string for the same reason. */
  @computed
  private get sentComments(): string {
    const comments: Record<string, string[]> = {};
    const items = [
      ...new Set([...this.parts, ...this.transcriptParts]),
      ...this.queuedPrompts.flatMap((prompt) => prompt.attachments),
    ];
    for (const item of items)
      if (item.kind === "annotation")
        for (const { entryId, artifactId, comment = "" } of item.annotations)
          if (entryId && artifactId === undefined) (comments[entryId] ??= []).push(comment);
    return JSON.stringify(comments);
  }

  /** Only reply references need the start of the vaulted quote before activation. */
  async readMessageReply(sessionId: string, reference: string, signal: AbortSignal) {
    const content = await ClientContext.consume(this)?.sessionChats.readAttachment(
      { sessionId, reference, limit: 8_000 },
      { signal: AbortSignal.any([this.signal, signal]) },
    );
    if (
      content?.kind !== "text" ||
      !content.ownerSessionId ||
      !isCakeChatSessionId(content.ownerSessionId)
    )
      return undefined;
    const reply = messageReplyContext(content.reference.name, content.text);
    return reply && { ...reply, sessionId: content.ownerSessionId };
  }

  get canPasteImages() {
    return (
      this.configuration?.supportsImageAttachments !== false && Boolean(this.props.addPastedImages)
    );
  }
  /** Attachments work but the active model is text-only: a pasted image gets an explanation. */
  get rejectsPastedImages() {
    return (
      this.configuration?.supportsAttachments !== false &&
      !this.canPasteImages &&
      Boolean(this.props.addPastedImages)
    );
  }
  rejectPastedImages() {
    this.props.rejectImages?.();
  }
  get canSuggestFiles() {
    return Boolean(this.props.suggestFiles);
  }
  @computed
  get queuePaused() {
    return this.props.queuePaused?.() ?? false;
  }

  /** Cake queues for Pi and for permanent chats, whatever those run on. */
  get nativeControls() {
    return (
      (this.configuration?.integration ?? "pi") === "pi" ||
      Boolean(this.configuration?.permanentChat)
    );
  }

  // Queue mutation support belongs to the opened owner, not to the catalog.
  // Direct steering does not imply promotion of a previously admitted input.
  private queueAction(
    action: "queuePause" | "queueSteer" | "queueSendNow" | "queueMove" | "queueEdit",
  ) {
    return (
      this.nativeControls || this.configuration?.session?.integrationCapabilities?.[action] === true
    );
  }

  get canChangeQueuePause() {
    return this.queueAction("queuePause") && Boolean(this.props.setQueuePaused);
  }

  get canPauseQueue() {
    return (
      this.canChangeQueuePause &&
      this.queuedPrompts.some((entry) => entry.state === "queued" && !entry.pending)
    );
  }

  async setQueuePaused(paused: boolean) {
    if (!this.canChangeQueuePause) return;
    this.cancelEnterContinuation();
    this.lastComposerTurnId = undefined;
    await this.props.setQueuePaused?.(paused);
  }

  get queuedPrompts(): readonly QueuedPrompt[] {
    const prompts = this.props.queuedPrompts?.() ?? [];
    return [
      ...prompts.filter((entry) => entry.state === "steering"),
      ...prompts.filter((entry) => entry.state === "queued"),
    ];
  }
  /** What the user sent, scheduled or opened: the queue above the message box. */
  get ownQueuedPrompts(): readonly QueuedPrompt[] {
    return this.queuedPrompts.filter((entry) => !entry.incoming);
  }
  /** Messages from others, next delivery first: the list of background activity. */
  get incomingPrompts(): readonly QueuedPrompt[] {
    const prompts = this.queuedPrompts.filter((entry) => entry.incoming);
    // Changing lanes removes a message before it returns under a new ID. Without this, the list
    // would lose its only message in between, and close the list the user is working in.
    const moving = this.steeringIncoming
      .filter((held) => !prompts.some((entry) => queuedInputKey(entry) === queuedInputKey(held)))
      .map((held) => ({ ...held, state: "steering" as const, pending: true }));
    return moving.length
      ? [
          ...prompts.filter((entry) => entry.state === "steering"),
          ...moving,
          ...prompts.filter((entry) => entry.state === "queued"),
        ]
      : prompts;
  }
  get canSteerDraft() {
    return (
      !this.nativeControls &&
      this.streaming &&
      Boolean(this.configuration?.supportsSteering) &&
      !this.queuePaused
    );
  }

  get canSteerQueuedPrompt() {
    return (
      this.queueAction("queueSteer") &&
      !(this.configuration?.permanentChat && !this.configuration.supportsSteering) &&
      !this.queuePaused &&
      Boolean(this.props.steerQueuedPrompt)
    );
  }
  get canStopAndSendQueuedPrompt() {
    return (
      this.queueAction("queueSendNow") &&
      !this.queuePaused &&
      Boolean(this.props.stopAndSendQueuedPrompt)
    );
  }
  get canReorderQueuedPrompt() {
    return this.queueAction("queueMove") && Boolean(this.props.reorderQueuedPrompt);
  }
  get canEditQueuedPrompt() {
    return this.queueAction("queueEdit") && Boolean(this.props.editQueuedPrompt);
  }
  get canRemoveQueuedPrompt() {
    return this.configuration?.supportsQueue !== false && Boolean(this.props.removeQueuedPrompt);
  }
  /** Nothing of this conversation has arrived yet, and nothing failed. */
  get messagesLoading() {
    return this.props.opening?.messagesLoading ?? false;
  }
  /** Nothing of this conversation arrived, and `error` says why. */
  get openingFailed() {
    return this.props.opening?.openingFailed ?? false;
  }
  get canRetryOpening() {
    return this.props.opening !== undefined;
  }
  retryOpening() {
    this.props.opening?.retryOpening();
  }
  get composerVisible() {
    return this.props.composerVisible?.() ?? true;
  }
  get composerConfiguration() {
    return this.props.modelPickerVisible?.() === false ? undefined : this.configuration;
  }
  get hideThinking() {
    return (
      this.props.hideThinking?.() ?? ChatPresentationContext.consume(this)?.hideThinking() ?? false
    );
  }
  get attachments() {
    return this.props.attachments?.() ?? [];
  }
  get annotations(): readonly Annotation[] {
    return this.props.annotations?.() ?? [];
  }
  get canAnnotate() {
    return this.configuration?.supportsAttachments !== false && Boolean(this.props.addAnnotation);
  }
  get focusRequestRevision() {
    return this.props.focusRequestRevision?.();
  }
  get focusRequestIsExplicit() {
    return this.props.focusRequestIsExplicit?.() ?? false;
  }
  get contextInspector() {
    return this.nativeControls ? this.props.contextInspector : undefined;
  }

  get usage() {
    return this.props.usage?.();
  }

  get estimatedContextUsage() {
    return this.props.estimatedContextUsage ?? false;
  }
  get error() {
    if (this.enterContinuationError)
      return { message: this.enterContinuationError, title: "Queued prompt" };
    if (this.transcriptInteraction.error) return this.transcriptInteraction.error;
    if (this.scheduledMessageInteraction.error)
      return {
        message: this.scheduledMessageInteraction.error,
        title: "Could not cancel scheduled message",
      };
    if (this.ephemeralInstructions.error)
      return {
        message: this.ephemeralInstructions.error,
        title: "Could not change the skill or instruction",
      };
    return this.props.error?.();
  }
  dismissFooterNotice(key: string) {
    this.dismissedFooterNotice = key;
  }
  /** A different footer notice, or none, means the dismissed failure is over. */
  observeFooterNotice(key: string | undefined) {
    if (this.dismissedFooterNotice !== undefined && key !== this.dismissedFooterNotice)
      this.dismissedFooterNotice = undefined;
  }
  get hasPendingDictation() {
    return !this.editingMessage && !!DictationContext.consume(this)?.()?.hasPendingSpeech(this.id);
  }
  get dictationSubmissionStatus() {
    return DictationContext.consume(this)?.()?.submissionStatus(this.id);
  }
  canSubmitDraft(value: string) {
    // An empty field can request finalization, never delivery. Admission checks real content below.
    return (
      this.canSubmitValue(value) ||
      (!this.submittingLocally &&
        this.pendingImagePastes === 0 &&
        this.composerIsEmpty(value) &&
        this.hasPendingDictation)
    );
  }

  get inputHistoryRevision() {
    return (
      (this.props.composerDraft?.().inputHistoryRevision ?? 0) + this.localInputHistoryRevision
    );
  }

  setDraft(value: string) {
    if (this.draft !== value) {
      this.draftRevision += 1;
      // Writing a new message ends transcript message selection.
      this.transcriptInteraction.clearMessageSelection();
    }
    if (this.props.setDraft) this.props.setDraft(value);
    else this.localDraft = value;
  }

  get sessionReferencePurposes() {
    const catalog = SessionReferenceContext.consume(this);
    const purposes = new Map<string, SessionPurpose>();
    for (const segment of splitComposerReferences(this.draft)) {
      if (!segment.sessionId) continue;
      const purpose = catalog?.sessionPurpose?.(segment.sessionId);
      if (purpose) purposes.set(segment.sessionId, purpose);
    }
    return purposes;
  }

  get sessionReferenceNames(): ReadonlyMap<string, string> {
    const catalog = SessionReferenceContext.consume(this);
    const names = new Map<string, string>();
    for (const segment of splitComposerReferences(this.draft)) {
      if (!segment.sessionId) continue;
      const title = catalog?.sessionTitle(segment.sessionId) ?? segment.sessionTitle;
      if (title) names.set(segment.sessionId, title);
    }
    return names;
  }

  @child get sessionReferencePicker(): CaptureDestinationPickerStore | undefined {
    const catalog = SessionReferenceContext.consume(this);
    return catalog
      ? createStore(CaptureDestinationPickerStore, {
          // Child reconciliation reads prop values on every access; keep catalog work lazy.
          routing: () => catalog.destinations,
        })
      : undefined;
  }

  get canMoveDraft() {
    return Boolean(
      this.props.composerDraft?.().hasContent &&
      !this.props.composerDraft?.().pendingImageImports &&
      !this.editingMessage &&
      !DraftMoveContext.consume(this)?.busy &&
      this.draftMovePicker,
    );
  }

  @child get draftMovePicker(): CaptureDestinationPickerStore | undefined {
    const moves = DraftMoveContext.consume(this);
    const sourceId = this.id;
    return moves
      ? createStore(CaptureDestinationPickerStore, {
          routing: () => moves.destinations(sourceId),
        })
      : undefined;
  }

  canForwardQueuedPrompt(entry: QueuedPrompt) {
    return Boolean(
      this.props.withdrawQueuedPrompt &&
      this.draftMovePicker &&
      (entry.itemId || entry.turnId) &&
      !entry.pending &&
      entry.editable !== false &&
      !entry.command &&
      !entry.provenance &&
      !entry.automatic &&
      !entry.scheduled &&
      !entry.source,
    );
  }

  isQueuedPromptAvailable(entry: QueuedPrompt) {
    return this.queuedPrompts.some(
      (item) =>
        item.id === entry.id && item.itemId === entry.itemId && item.turnId === entry.turnId,
    );
  }

  async forwardQueuedPrompt(entry: QueuedPrompt, text: string, destination: CaptureDestination) {
    const original = JSON.stringify(restoreOriginal(entry));
    const verifySource = () => {
      const current = this.queuedPrompts.find((item) => item.id === entry.id);
      if (
        !current ||
        current.itemId !== entry.itemId ||
        current.turnId !== entry.turnId ||
        !this.canForwardQueuedPrompt(current) ||
        JSON.stringify(restoreOriginal(current)) !== original
      )
        throw new Error("That queued message is no longer available to forward.");
    };
    verifySource();
    if (!text.trim() && !entry.attachments.length) return false;
    return DraftMoveContext.consume(this)!.forwardQueued(
      this.id,
      // It becomes a draft again, so it goes back to what the user said, unless they edited it.
      text === entry.text
        ? restoreOriginal(entry)
        : { text, attachments: entry.attachments.slice() },
      destination,
      this.signal,
      verifySource,
      () => this.props.withdrawQueuedPrompt!(entry),
    );
  }

  moveDraft(destination: CaptureDestination) {
    const source = this.props.composerDraft?.();
    if (source && !this.editingMessage)
      return DraftMoveContext.consume(this)?.move(this.id, source, destination);
  }

  moveDraftToNewSession(projectPath: string) {
    const source = this.props.composerDraft?.();
    if (source && !this.editingMessage)
      return DraftMoveContext.consume(this)?.move(this.id, source, {
        kind: "new-project-session",
        projectPath,
      });
  }

  showComposerContextMenu(selection: string, x: number, y: number, field: ComposerInputElement) {
    return ClientContext.consume(this)!.electron.showComposerContextMenu(
      {
        selection,
        x,
        y,
        canInsertModel: Boolean(this.configuration),
        canInsertSession: Boolean(this.sessionReferencePicker),
        canMoveDraft: this.canMoveDraft,
      },
      { signal: this.signal, field },
    );
  }

  private divertingQueuedId: string | undefined;

  canSendQueuedToSideChat(entry: QueuedPrompt) {
    return (
      this.nativeControls &&
      Boolean(this.props.sendQueuedToSideChat) &&
      !entry.pending &&
      entry.editable !== false &&
      !entry.command &&
      !entry.provenance &&
      !entry.automatic &&
      !entry.scheduled
    );
  }

  get sendingQueuedToSideChat() {
    return this.divertingQueuedId !== undefined;
  }

  async sendQueuedToSideChat(id: string) {
    const entry = this.queuedPrompts.find((item) => item.id === id);
    if (!entry || !this.canSendQueuedToSideChat(entry) || this.sendingQueuedToSideChat) return;
    this.divertingQueuedId = id;
    try {
      await this.props.sendQueuedToSideChat?.(id);
    } finally {
      this.divertingQueuedId = undefined;
    }
  }

  private submissionSubject(): MessageSubject | undefined {
    if (!this.props.openSubject) return;
    const open = this.props.openSubject();
    if (open) return { open };
    const targets = new Set(
      this.props
        .composerDraft?.()
        .attachments.flatMap(({ replyTodo }) =>
          replyTodo?.sessionId === this.id ? [replyTodo.id] : [],
        ),
    );
    const [selectedTodoId] = targets;
    if (selectedTodoId === undefined) return;
    return { selectedTodoId: targets.size > 1 ? null : selectedTodoId };
  }

  async submit(
    value = this.draft,
    options?: {
      renderUserMessageAsMarkdown?: boolean;
      steer?: boolean;
      enterContinuation?: number;
      /** Only the composer owns this target; programmatic submits do not replace it. */
      composer?: "enter" | "other" | "voice";
      /** Only supplied by the composer's actual keyboard Enter-submit path. */
      composerEnter?: AbortSignal;
      /** The person sent this here and may have opened another chat since. */
      unselected?: boolean;
    },
  ) {
    // A cleared in-flight draft or an unread image is not an intentional empty
    // submission. Never let it fall through to steering an unrelated queue head.
    if (this.submittingLocally || this.pendingImagePastes > 0) {
      if (this.enterContinuation?.generation === options?.enterContinuation)
        this.cancelEnterContinuation();
      return false;
    }
    if (
      options?.steer
        ? !this.canSteerDraft
        : this.loading && this.configuration?.supportsQueue === false
    )
      return false;
    if (value !== this.draft) this.setDraft(value);
    const dictation = DictationContext.consume(this)?.();
    if (this.composerIsEmpty(value) && !this.hasPendingDictation) {
      if (!this.canSteerQueuedPrompt || options?.composer !== "enter" || !this.lastComposerTurnId)
        return false;
      // After focus has moved, a deliberate empty Enter in the input may resume
      // the exact turn, but cannot choose a different row or wait for a missing one.
      const own = this.composerQueueTarget(this.lastComposerTurnId);
      if (!own) return false;
      const completed = own.state === "steering" ? 1 : 0;
      const generation = this.beginEnterContinuation();
      this.enterContinuation = {
        generation,
        turnId: this.lastComposerTurnId,
        requested: completed + 1,
        completed,
      };
      return true;
    }
    const composerSubmission = options?.composer && !this.editingMessage;
    const pausedSubmission = composerSubmission && this.queuePaused;
    if (pausedSubmission) this.cancelEnterContinuation();
    if (composerSubmission) this.lastComposerTurnId = undefined;
    const conversationId = this.id;
    // Before dictation or other asynchronous preparation, during which the person can open another.
    const subject = this.submissionSubject();
    this.submittingLocally = true;
    let submission: DictationSubmission | undefined;
    let accepted = false;
    try {
      if (!this.editingMessage && dictation) {
        const context = [...this.attachments, ...this.annotations];
        submission = await dictation.prepareSubmission(conversationId);
        if (submission) {
          // Recognition owns only the text insertion. Never consume a changed attachment set,
          // a different chat, or an edit made while the microphone was draining.
          if (
            !submission.ready ||
            this.signal.aborted ||
            this.id !== conversationId ||
            this.editingMessage ||
            this.pendingImagePastes
          )
            return false;
          const current = [...this.attachments, ...this.annotations];
          if (context.length !== current.length || context.some((item, i) => item !== current[i]))
            return false;
          value = this.draft;
          if (this.composerIsEmpty(value)) return false;
        }
      }
      if (!this.props.canSubmit(value, options?.unselected)) {
        if (this.enterContinuation?.generation === options?.enterContinuation)
          this.cancelEnterContinuation();
        return false;
      }
      // Capture the actual admitted input after final recognition, before delivery
      // can clear the draft/attachments or end an edit. Only Enter carries this signal.
      const enterSubmission =
        options?.composerEnter &&
        (value.trim() || this.attachments.length || this.annotations.length) &&
        !this.editingMessage &&
        // Slash commands can succeed without submitting a user message.
        !value.trimStart().startsWith("/");
      // Record composer sends without changing the reader's transcript position.
      // Editing an earlier message rewrites history in place instead.
      if (!this.editingMessage) this.transcriptInteraction.noteSentMessage();
      SentMessageContext.consume(this)?.(conversationId, "composer");
      const submittedRevision = this.draftRevision;
      const inputHistoryRevision = this.inputHistoryRevision;
      let revealed = false;
      const revealSubmission = () => {
        if (
          !revealed &&
          enterSubmission &&
          !options?.composerEnter?.aborted &&
          !this.signal.aborted &&
          this.id === conversationId
        ) {
          revealed = true;
          this.transcriptInteraction.acceptComposerEnterSubmission();
        }
      };
      const submitted = await this.props.submit(value, {
        renderUserMessageAsMarkdown:
          options?.renderUserMessageAsMarkdown ?? shouldRenderMarkdown(value),
        ...(options?.steer ? { steer: true } : null),
        ...(options?.unselected ? { unselected: true } : null),
        onSubmitted: revealSubmission,
        ...(subject ? { subject } : null),
        postProcessPrompt: Boolean(composerSubmission && options?.composer !== "voice"),
        ...(composerSubmission ? { skipPausedQueue: true } : null),
      });
      accepted = submitted !== false;
      if (accepted && this.inputHistoryRevision === inputHistoryRevision)
        this.localInputHistoryRevision += 1;
      // End ownership before clearing the controlled draft can request an insertion restart.
      dictation?.completeSubmission(submission, accepted);
      if (submitted !== false && this.draft === value && this.draftRevision === submittedRevision)
        this.setDraft("");
      const turnId =
        composerSubmission &&
        !pausedSubmission &&
        !value.trimStart().startsWith("/") &&
        submitted &&
        submitted !== true
          ? submitted.turnId
          : undefined;
      if (turnId) this.lastComposerTurnId = turnId;
      const continuation = this.enterContinuation;
      if (continuation && continuation.generation === options?.enterContinuation) {
        if (turnId) this.enterContinuation = { ...continuation, turnId };
        else this.cancelEnterContinuation();
      }
      // Other composer ports may only report acceptance through their result.
      if (accepted && submitted !== undefined) revealSubmission();
      return submitted !== false;
    } finally {
      dictation?.completeSubmission(submission, accepted);
      if (
        this.enterContinuation?.generation === options?.enterContinuation &&
        !this.enterContinuation?.turnId
      )
        this.cancelEnterContinuation();
      this.submittingLocally = false;
    }
  }

  private composerIsEmpty(value = this.draft) {
    return !value.trim() && this.attachments.length === 0 && this.annotations.length === 0;
  }

  private composerQueueTarget(turnId: string): QueuedPrompt | undefined {
    return this.queuedPrompts.find(
      (entry) =>
        entry.turnId === turnId &&
        !entry.pending &&
        !entry.command &&
        !entry.source &&
        !entry.scheduled &&
        !entry.automatic &&
        !entry.provenance,
    );
  }

  steerQueuedPrompt(id: string) {
    if (!this.canSteerQueuedPrompt) return false;
    const entry = this.incomingPrompts.find((item) => item.id === id);
    const steering = this.props.steerQueuedPrompt?.(id);
    if (entry && steering instanceof Promise) {
      const release = () => {
        this.steeringIncoming = this.steeringIncoming.filter((held) => held.id !== id);
      };
      this.steeringIncoming = [...this.steeringIncoming, entry];
      void steering.then(release, release);
    }
    return steering;
  }
  stopAndSendQueuedPrompt(id: string) {
    if (!this.canStopAndSendQueuedPrompt) return;
    return this.sharedRunPrompt.attempt("send", (confirmSharedRun) =>
      this.props.stopAndSendQueuedPrompt?.(id, confirmSharedRun),
    );
  }
  reorderQueuedPrompt(id: string, position: number) {
    if (!this.canReorderQueuedPrompt) return;
    return this.props.reorderQueuedPrompt?.(id, position);
  }
  editQueuedPrompt(id: string, text: string) {
    if (!this.canEditQueuedPrompt) return Promise.resolve(false);
    return this.props.editQueuedPrompt?.(id, text) ?? Promise.resolve(false);
  }
  removeQueuedPrompt(id: string) {
    const turnId = this.queuedPrompts.find((entry) => entry.id === id)?.turnId;
    if (turnId && this.transcriptInteraction.resultReveal?.responseTurnId === turnId)
      this.transcriptInteraction.cancelResultReveal();
    this.props.removeQueuedPrompt?.(id);
  }
  editLastUserMessage(entryId: string) {
    this.props.editLastUserMessage?.(entryId);
  }
  abort() {
    return this.sharedRunPrompt.attempt("stop", (confirmSharedRun) =>
      this.props.abort?.(confirmSharedRun),
    );
  }
  stopAfterStep(stop: boolean) {
    if (!this.canStopAfterStep) return;
    return this.sharedRunPrompt.attempt("stop", (confirmSharedRun) =>
      this.props.stopAfterStep?.(stop, confirmSharedRun),
    );
  }
  async addPastedImages(files: readonly File[]) {
    this.pendingImagePastes += 1;
    try {
      await this.props.addPastedImages?.(files);
    } finally {
      this.pendingImagePastes -= 1;
    }
  }
  removeAttachment(index: number) {
    this.props.removeAttachment?.(index);
  }
  addAnnotation(annotation: Omit<Annotation, "id">) {
    return this.props.addAnnotation?.(annotation);
  }
  updateAnnotation(id: string, update: Partial<Omit<Annotation, "id">>) {
    this.props.updateAnnotation?.(id, update);
  }
  removeAnnotation(id: string) {
    this.props.removeAnnotation?.(id);
  }
  suggestFiles(prefix: string) {
    return this.props.suggestFiles?.(prefix) ?? Promise.resolve([]);
  }
}
