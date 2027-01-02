import { widgetItemFromPart } from "../../utils/widget-item-parts";
import { ArtifactPresentationContext } from "./context/ArtifactPresentationContext";
import type { ArtifactPresentationContext as ViewContext } from "../../contracts/artifacts/artifact-presentation-context";
import {
  Store,
  child,
  createStore,
  observable,
  untracked,
  effect as reactiveEffect,
} from "r-state-tree";
import type { MessageDelivery } from "../../contracts/conversations/conversation-data";
import type { Attachment, UiPart } from "../../contracts/conversations/session-contract";
import {
  originalOf,
  restoreOriginal,
  type OriginalInput,
} from "../../contracts/conversations/original-input";
import { parseBuiltinCommand } from "../../contracts/conversations/session-contract";
import type { StoreEvent } from "../events/StoreEvent";
import { describeError } from "../lib/error-details";
import { OptimisticUserMessagesStore } from "./OptimisticUserMessagesStore";
import { HostConnectionContext } from "./context/HostConnectionContext";
import { heldEdit, restoredDelivery } from "../client/outbox-message";
import { ClientContext } from "./context/ClientContext";
import { MessageDropped, MessageTakenBack, type OutgoingMessage } from "./MessageOutboxStore";
import { TranscriptAttachmentImagesStore } from "./TranscriptAttachmentImagesStore";
import { ToastContext } from "./context/ToastContext";
import type { QueuedPrompt } from "./ChatStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import type { ReviewChatContext } from "../../contracts/reviews/review-chat-context";

/** What a message is about, taken when the person sends it. */
export interface MessageSubject {
  /** The to-do they attached or replied to. Null if there are several. */
  selectedTodoId?: string | null;
  /** The to-do or topic that the chat showed alone. */
  open?: OpenSubject;
}

export interface OpenSubject {
  readonly id: string;
  readonly title: string;
  readonly kind: "todo" | "topic";
}

/** Busy integrations queue follow-ups natively; steering interrupts the running turn. */
export type ConversationDelivery = "prompt" | "steer" | "follow-up";

export interface ConversationDeliveryInput {
  sessionId: string;
  text: string;
  attachments: Attachment[];
  /** What the person said, if `text` or a comment was cleaned up. */
  original?: OriginalInput;
  delivery: ConversationDelivery;
  renderUserMessageAsMarkdown: boolean;
  presentationMode?: ProjectSessionPresentationMode;
  artifactPresentation?: ViewContext | null;
  reviewContext?: ReviewChatContext;
  selectedTodoId?: string | null;
  openSubjectId?: string;
  /** Captured once per input; implementation carries it through existing delivery, not a new queue. */
  responseMode?: ConversationResponseMode;
  /** Aborted when the person cancels a send that is taking too long. */
  signal?: AbortSignal;
  /** The optimistic row's id, which becomes the turn id of the stored input and its row. */
  clientId?: string;
  skipPausedQueue?: boolean;
}

/** Settles with the cleaned message. The attachments keep their number and order. */
export type MessageCleanup = (
  signal: AbortSignal,
) => Promise<Pick<ConversationDeliveryInput, "text" | "attachments">>;

/** After this long without an answer, the composer offers to cancel the send. */
export const DELIVERY_STALL_MS = 10_000;

export interface ConversationDeliveryStoreProps {
  sessionId(): string | undefined;
  canonicalParts(): UiPart[];
  isTurnSettled(turnId: string): boolean;
  /** The agent works on this turn now. */
  isTurnActive(turnId: string): boolean;
  captureReviewContext?(): ReviewChatContext | undefined;
  isStreaming(): boolean;
  hasQueuedOrActiveInput(): boolean;
  queuePaused(): boolean;
  canSteer(): boolean;
  deliver(input: ConversationDeliveryInput): Promise<boolean | void | { turnId: string }>;
  /** What the outbox keeps of a message while `deliver` and its preparation still run. */
  outgoing(input: ConversationDeliveryInput): {
    readonly message: OutgoingMessage;
    readonly held: "send" | "return";
  };
  /** Settles with its turn ID once the agent has the new message. */
  editMessage(
    input: Omit<ConversationDeliveryInput, "delivery"> & { entryId: string },
  ): Promise<string>;
  compact(sessionId: string, instructions?: string): Promise<void>;
  /** The session's integration defines this slash command, so it is ordinary input. */
  ownsCommand?(text: string): boolean;
  operations: SessionOperationCoordinatorStore;
  operationOwner: string;
  restoreDraft(text: string, attachments: readonly Attachment[]): void;
  replaceDraft(text: string, attachments: readonly Attachment[]): void;
  hasDraft(): boolean;
  requestFocus(): void;
  editorText?(entryId: string): string | undefined;
  presentationMode?(): ProjectSessionPresentationMode;
  responseMode?(edit?: boolean): ConversationResponseMode;
}

/** Owns optimistic projection, operation correlation, editing, and delivery failure recovery. */
export class ConversationDeliveryStore extends Store<ConversationDeliveryStoreProps> {
  editingEntryId: string | undefined;
  error: string | undefined;
  errorDetails: string | undefined;
  /** The sends that have waited past DELIVERY_STALL_MS. */
  private readonly stalled = observable(new Set<string>());
  private readonly sending = observable(new Map<string, AbortController>());
  /** Without an outbox, a send that fails while it is taken back waits for the server's word. */
  private readonly takingBack = observable(new Map<string, Promise<MessageDelivery>>());
  /** Composer admissions behind prompt post-processing cannot overtake it. */
  private preparingAdmission: Promise<void> | undefined;
  private readonly preparingControllers = observable(new Map<string, AbortController>());
  /** Composers of this chat that are on screen. */
  private composers = 0;

  @child
  get optimisticUserMessages(): OptimisticUserMessagesStore {
    return createStore(OptimisticUserMessagesStore, {
      canonicalParts: this.props.canonicalParts,
      isTurnSettled: this.props.isTurnSettled,
      unsentState: (id) => this.unsentState(id),
    });
  }

  @child
  get attachmentImages(): TranscriptAttachmentImagesStore {
    return createStore(TranscriptAttachmentImagesStore, { sessionId: this.props.sessionId });
  }

  constructor(props: ConversationDeliveryStore["props"]) {
    super(props);
    this.effect(() => {
      const sessionId = this.props.sessionId();
      const waiting = sessionId
        ? this.outbox
            ?.restoredFor(sessionId)
            .filter(({ refusal }) => refusal === undefined || this.composers > 0)
        : undefined;
      if (waiting?.length) untracked(() => waiting.forEach((message) => void this.adopt(message)));
    });
    this.effect(() => {
      const { outbox } = this;
      if (!outbox) return;
      // A turn that runs or ended is proof enough, also while the answer is late.
      const arrived = this.activeOperations.filter(
        (id) => this.props.isTurnActive(id) || this.props.isTurnSettled(id),
      );
      untracked(() => arrived.forEach((id) => outbox.confirm(id)));
    });
  }

  /** Called by a composer on screen. A message that was not sent returns to the chat only then. */
  retainComposer() {
    this.composers += 1;
    let released = false;
    return () => {
      if (!released) this.composers -= 1;
      released = true;
    };
  }

  /** Something is on its way to the agent. A message that waits for a connection is not. */
  get sendingNow() {
    return this.activeOperations.some((id) => !this.unsentState(id));
  }

  /** Set while a message waits for a connection, or while the person takes it back. */
  private unsentState(id: string) {
    if (!this.outbox) return this.takingBack.has(id) ? "taking-back" : undefined;
    const state = this.outbox.state(id);
    return state === "sending" ? undefined : state;
  }

  isTakingBack(id: string) {
    return this.unsentState(id) === "taking-back";
  }

  private get outbox() {
    return ClientContext.consume(this)?.outbox;
  }

  /** Shows a message that was still waiting when the page was loaded again. */
  private async adopt({
    id,
    operation,
    sessionId,
    input,
  }: OutgoingMessage & { readonly id: string }) {
    const answer = this.outbox!.adopt(id, this.signal);
    const attachments = [...(input.attachments ?? [])];
    const entryId = "entryId" in input ? String(input.entryId) : undefined;
    // A side chat has its own transcript, which does not exist yet.
    const delivery = restoredDelivery(operation);
    this.props.operations.start(this.props.operationOwner, id);
    if (delivery)
      this.addPending(
        id,
        input.text,
        attachments,
        delivery,
        "renderUserMessageAsMarkdown" in input && input.renderUserMessageAsMarkdown === true,
        entryId,
      );
    try {
      await answer;
    } catch (error) {
      if (this.signal.aborted) return;
      this.optimisticUserMessages.remove(id);
      this.giveBack(id, { operation, sessionId, input }, error);
    } finally {
      this.finish(id);
    }
  }

  /**
   * Returns a message that was not sent. While its chat is not on screen, the outbox keeps it where
   * the person sees it and a closed app does not lose it.
   */
  giveBack(
    id: string,
    message: OutgoingMessage,
    error?: unknown,
    draftAttachments?: readonly Attachment[],
  ) {
    if (error instanceof MessageDropped) return;
    const { outbox } = this;
    if (outbox && !this.composers)
      return outbox.refuse(
        id,
        message,
        error === undefined ? "Its session was not ready." : describeError(error).message,
      );
    if (error !== undefined && !(error instanceof MessageTakenBack)) this.reportError(error);
    const { text, attachments } = restoreOriginal({
      ...message.input,
      // Only the local draft retains the reply target on each attachment.
      attachments: draftAttachments ?? message.input.attachments ?? [],
    });
    // An edit stays an edit, unless the person has typed something else since.
    if (!("entryId" in message.input) || this.props.hasDraft())
      return this.props.restoreDraft(text, attachments);
    this.props.replaceDraft(text, attachments);
    this.editingEntryId = String(message.input.entryId);
  }

  /**
   * Returns a message to the composer, also one that waits in Cake's queue. If the agent already has
   * it, it stays sent, and the person is told. `shown` is the row of one in Cake's queue.
   */
  async takeBack(id: string, shown?: QueuedMessage) {
    const sessionId = this.props.sessionId();
    const client = ClientContext.consume(this);
    if (!sessionId || !client || this.unsentState(id) === "taking-back") return;
    if (this.cancelPreparing(id)) return;
    const row =
      shown ?? this.optimisticUserMessages.queuedMessages.find((message) => message.id === id);
    // Cake has answered, so only its row still has the text.
    const confirmed =
      row && !this.activeOperations.includes(id) ? confirmedMessage(sessionId, id, row) : undefined;
    try {
      let status: MessageDelivery;
      if (client.outbox) {
        // `adopt` shows the one that the outbox keeps again, and returns its text.
        if (confirmed) this.optimisticUserMessages.remove(id);
        status = await (confirmed
          ? client.outbox.recall(id, confirmed)
          : client.outbox.takeBack(id));
      } else {
        const answer = client.sessionChats.withdrawMessage({ sessionId, messageId: id });
        this.takingBack.set(id, answer);
        status = await answer;
      }
      if (this.signal.aborted) return;
      if (status !== "withdrawn") this.reportAlreadySent(id);
      else if (!confirmed) this.sending.get(id)?.abort(new MessageTakenBack());
      else if (!client.outbox) {
        this.optimisticUserMessages.remove(id);
        this.giveBack(id, confirmed);
      }
    } catch (error) {
      // It goes on, and can be cancelled again.
      this.takingBack.delete(id);
      if (!this.signal.aborted) this.reportError(error);
    } finally {
      if (confirmed) this.takingBack.delete(id);
    }
  }

  /**
   * Cancels the user's own message in Cake's queue. Without an outbox, `remove` asks for it, and
   * says whether it was still there.
   */
  async takeBackQueued(row: QueuedMessage, remove: () => Promise<boolean>) {
    const sessionId = this.props.sessionId();
    if (!sessionId) return;
    if (this.outbox && row.turnId) return this.takeBack(row.turnId, row);
    if ((await remove()) && !this.signal.aborted)
      this.giveBack(row.turnId ?? row.id, confirmedMessage(sessionId, row.turnId, row));
  }

  private takenBack(id: string) {
    return this.takingBack.get(id)?.catch(() => undefined);
  }

  private reportAlreadySent(id: string) {
    ToastContext.consume(this)?.show({
      title: "Already sent",
      message: "The agent had the message before you cancelled it.",
      coalesceKey: `already-sent:${id}`,
    });
  }

  /** Stops a message that has not been handed over yet. Its text returns to the composer. */
  private cancelPreparing(id: string) {
    const controller = this.preparingControllers.get(id);
    if (!controller) return false;
    controller.abort(new MessageTakenBack());
    // It has not left, so this needs no answer from Cake.
    void this.outbox?.takeBack(id);
    return true;
  }

  get activeOperations() {
    return this.props.operations.active(this.props.operationOwner);
  }

  get parts() {
    return this.optimisticUserMessages.parts;
  }

  async send(
    text: string,
    attachments: Attachment[],
    delivery: ConversationDelivery,
    restoreOnError: boolean,
    renderUserMessageAsMarkdown: boolean,
    skipPausedQueue?: boolean,
    postProcessPrompt?: MessageCleanup,
    subject?: MessageSubject,
  ): Promise<boolean | { turnId: string }> {
    const sessionId = this.props.sessionId();
    if (!sessionId || (!text && attachments.length === 0)) return false;
    this.clearError();
    const builtin = this.props.ownsCommand?.(text) ? undefined : parseBuiltinCommand(text);
    if (builtin?.name === "compact")
      return this.compact(sessionId, builtin.args || undefined, text, attachments, restoreOnError);

    const operationId = this.props.operations.start(this.props.operationOwner);
    const controller = new AbortController();
    const previous = this.preparingAdmission;
    const preparing = Boolean(postProcessPrompt || previous);
    const paused = this.props.queuePaused();
    // A send accepted before a Pause waits with the others when cleanup completes.
    const skipOnAdmission = Boolean(skipPausedQueue && (!preparing || paused));
    const state =
      delivery === "steer"
        ? "steering"
        : skipOnAdmission && paused
          ? this.pastPauseState()
          : preparing && (paused || previous || this.props.hasQueuedOrActiveInput())
            ? "queued"
            : this.deliveryState(delivery);
    // Slash input can complete without creating any Pi transcript message.
    if (subject?.selectedTodoId || subject?.open || !text.startsWith("/")) {
      this.optimisticUserMessages.add(
        operationId,
        text,
        attachments,
        state === "sending" && postProcessPrompt ? "processing" : state,
        renderUserMessageAsMarkdown,
        undefined,
        preparing
          ? {
              preparation: postProcessPrompt ? "processing" : "waiting",
              skipPausedQueue: skipOnAdmission,
            }
          : undefined,
        subject,
      );
    }
    const input: ConversationDeliveryInput = {
      sessionId,
      text,
      attachments,
      delivery,
      renderUserMessageAsMarkdown,
      responseMode: this.props.responseMode?.() ?? "text",
      artifactPresentation: ArtifactPresentationContext.consume(this)?.capture(sessionId),
      reviewContext: this.props.captureReviewContext?.(),
      selectedTodoId: subject?.selectedTodoId,
      openSubjectId: subject?.open?.id,
      signal: controller.signal,
      clientId: operationId,
      ...(skipOnAdmission ? { skipPausedQueue: true } : null),
      presentationMode: this.props.presentationMode?.(),
    };
    const outgoing = this.outbox && this.props.outgoing(input);
    if (outgoing)
      this.outbox.hold(
        operationId,
        outgoing.message,
        outgoing.held,
        this.props.hasQueuedOrActiveInput(),
      );
    // The outbox has the message now, so the composer is free for the next one.
    const handedOver = this.outbox && !text.startsWith("/") ? { turnId: operationId } : undefined;
    if (!preparing) {
      const admitted = this.admit(operationId, input, controller, restoreOnError);
      return handedOver ?? admitted;
    }
    this.preparingControllers.set(operationId, controller);
    const pending = this.admit(
      operationId,
      input,
      controller,
      restoreOnError,
      state,
      previous,
      postProcessPrompt,
    );
    // A cancelled message ends before those ahead of it. The next one still waits for them.
    const settled = Promise.allSettled([previous, pending]).then(() => {
      if (this.preparingAdmission === settled) this.preparingAdmission = undefined;
    });
    this.preparingAdmission = settled;
    // The preview and its reserved admission ID already exist. The agent will only
    // receive the finalized input, after all earlier composer admissions settle.
    return postProcessPrompt ? { turnId: operationId } : (handedOver ?? pending);
  }

  private async admit(
    operationId: string,
    input: ConversationDeliveryInput,
    controller: AbortController,
    restoreOnError: boolean,
    previewState?: "sending" | "queued" | "steering",
    previous?: Promise<unknown>,
    postProcessPrompt?: MessageCleanup,
  ): Promise<boolean | { turnId: string }> {
    let sent: Pick<ConversationDeliveryInput, "text" | "attachments" | "original"> = input;
    const { outbox } = this;
    const giveBack = (error?: unknown) => {
      if (!restoreOnError) {
        if (error !== undefined && !(error instanceof MessageTakenBack)) this.reportError(error);
        return;
      }
      // The person gets back what they said, not the cleaned text.
      this.giveBack(operationId, this.props.outgoing(input).message, error, input.attachments);
    };
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const signal = AbortSignal.any([this.signal, controller.signal]);
      if (previous) await untilAborted(previous, signal);
      signal.throwIfAborted();
      if (postProcessPrompt) {
        // Without a connection the raw text goes straight to the outbox, which survives a reload.
        const online = new AbortController();
        const connection = HostConnectionContext.consume(this);
        const stopWatching = reactiveEffect(() => {
          if (connection?.connected === false) online.abort();
        });
        const cleaning = AbortSignal.any([signal, online.signal]);
        try {
          const cleaned = await untilAborted(postProcessPrompt(cleaning), cleaning);
          const text = cleaned.text.trim();
          // Cleanup cannot turn a message into a command or erase its text.
          if ((text || !input.text) && !/^[!/]/.test(text)) {
            const next = { text, attachments: cleaned.attachments };
            const original = originalOf(input, next);
            if (original) sent = { ...next, original };
          }
        } catch {
          // Use the accepted raw draft if optional cleanup failed.
        } finally {
          stopWatching();
        }
      }
      signal.throwIfAborted();
      if (previewState) this.optimisticUserMessages.finalize(operationId, sent, previewState);
      this.preparingControllers.delete(operationId);
      this.sending.set(operationId, controller);
      const watch = () => {
        stallTimer = setTimeout(() => {
          // Without a connection the message itself says that it is waiting.
          if (this.unsentState(operationId)) watch();
          else this.stalled.add(operationId);
        }, DELIVERY_STALL_MS);
      };
      watch();
      const delivered = await untilAborted(
        this.props.deliver({ ...input, ...sent }).then(
          async (delivered) => {
            // Cake has it, but cancelling can still remove it from the queue.
            if ((await this.takenBack(operationId)) === "withdrawn") throw new MessageTakenBack();
            return delivered;
          },
          async (error: unknown) => {
            if ((await this.takenBack(operationId)) === "delivered") return true;
            throw error;
          },
        ),
        controller.signal,
      );
      if (this.signal.aborted) {
        this.finish(operationId);
        return false;
      }
      if (delivered === false) {
        this.optimisticUserMessages.remove(operationId);
        this.finish(operationId);
        giveBack();
        return false;
      }
      // Admission names the input. A slash or shell command does not take the sender's id.
      if (delivered && delivered !== true)
        this.optimisticUserMessages.confirm(operationId, delivered.turnId);
      this.finish(operationId);
      return delivered ?? true;
    } catch (error) {
      if (this.signal.aborted) {
        this.finish(operationId);
        return false;
      }
      this.optimisticUserMessages.remove(operationId);
      this.finish(operationId);
      // A send the person canceled is not a failure; its text simply returns to the composer.
      // Whoever else stopped it has dealt with its text.
      const { aborted, reason } = controller.signal;
      if (!aborted) giveBack(error);
      else if (reason instanceof MessageTakenBack) giveBack(reason);
      return false;
    } finally {
      if (this.signal.aborted) outbox?.abandon(operationId);
      else outbox?.release(operationId);
      if (this.preparingControllers.delete(operationId)) this.finish(operationId);
      clearTimeout(stallTimer);
      this.sending.delete(operationId);
      this.takingBack.delete(operationId);
      this.stalled.delete(operationId);
    }
  }

  /** The last stalled message in the transcript. One in the queue has its own Cancel button. */
  private get stalledOperationId() {
    const queued = new Set(this.optimisticUserMessages.queuedMessages.map(({ id }) => id));
    return [...this.stalled].findLast((id) => !queued.has(id) && !this.unsentState(id));
  }

  get sendStalled() {
    return this.stalledOperationId !== undefined;
  }

  cancelStalledSend() {
    if (this.stalledOperationId) void this.takeBack(this.stalledOperationId);
  }

  async sendEdit(
    entryId: string,
    text: string,
    attachments: Attachment[],
    renderUserMessageAsMarkdown: boolean,
  ) {
    const sessionId = this.props.sessionId();
    if (!sessionId) return false;
    const operationId = this.props.operations.start(this.props.operationOwner);
    this.addPending(operationId, text, attachments, "prompt", renderUserMessageAsMarkdown, entryId);
    const presentationMode = this.props.presentationMode?.();
    const input = {
      sessionId,
      entryId,
      clientId: operationId,
      text,
      attachments,
      renderUserMessageAsMarkdown,
      responseMode: this.props.responseMode?.(true) ?? "text",
      artifactPresentation: ArtifactPresentationContext.consume(this)?.capture(sessionId),
      ...(presentationMode === undefined ? null : { presentationMode }),
    };
    const { outbox } = this;
    const message = heldEdit(input);
    outbox?.hold(operationId, message, "send");
    try {
      this.optimisticUserMessages.confirm(operationId, await this.props.editMessage(input));
      this.finish(operationId);
      return true;
    } catch (error) {
      if (this.signal.aborted) {
        this.finish(operationId);
        return false;
      }
      this.optimisticUserMessages.remove(operationId);
      this.finish(operationId);
      this.giveBack(operationId, message, error);
      return false;
    } finally {
      if (this.signal.aborted) outbox?.abandon(operationId);
      else outbox?.release(operationId);
    }
  }

  beginEditMessage(entryId: string) {
    if (!this.props.sessionId() || this.props.isStreaming()) return undefined;
    const parts = this.props.canonicalParts();
    const userPart = parts.find(
      (part) =>
        ((part.kind === "text" && part.role === "user") || part.kind === "skill") &&
        part.entryId === entryId,
    );
    if (!userPart || (userPart.kind !== "text" && userPart.kind !== "skill")) return undefined;
    if (userPart.kind === "text" && userPart.role !== "user") return undefined;
    const userPartIndex = parts.indexOf(userPart);
    const lastAssistantIndex = parts.findLastIndex(
      (part, index) => index < userPartIndex && part.kind === "text" && part.role === "assistant",
    );
    const nextAssistantOffset = parts
      .slice(userPartIndex + 1)
      .findIndex((part) => part.kind === "text" && part.role === "assistant");
    const end = nextAssistantOffset < 0 ? parts.length : userPartIndex + 1 + nextAssistantOffset;
    this.props.replaceDraft(
      this.props.editorText?.(entryId) ??
        (userPart.kind === "text" ? userPart.text : userPart.content),
      attachmentsFromParts(parts.slice(lastAssistantIndex + 1, end)),
    );
    this.editingEntryId = entryId;
    this.props.requestFocus();
    return userPart.kind === "text" && userPart.renderAs === "markdown";
  }

  cancelEdit() {
    this.editingEntryId = undefined;
  }

  receive(event: StoreEvent) {
    if (event.type === "agent-availability-changed" && event.availability.state === "unavailable") {
      for (const controller of this.preparingControllers.values()) controller.abort();
      this.preparingControllers.clear();
      for (const operationId of this.activeOperations.slice()) this.finish(operationId);
      this.optimisticUserMessages.clear();
      return;
    }
    if (
      (event.type === "operation-completed" || event.type === "operation-failed") &&
      event.operationId &&
      this.activeOperations.includes(event.operationId)
    ) {
      if (event.type === "operation-failed") {
        this.preparingControllers.get(event.operationId)?.abort();
        this.preparingControllers.delete(event.operationId);
        const pending = this.optimisticUserMessages.remove(event.operationId);
        if (pending) this.props.restoreDraft(pending.text, pending.attachments);
        this.error = event.message;
        this.errorDetails = event.details ?? event.message;
      }
      this.finish(event.operationId);
    }
  }

  reportError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }

  clearError() {
    this.error = undefined;
    this.errorDetails = undefined;
  }

  private async compact(
    sessionId: string,
    instructions: string | undefined,
    text: string,
    attachments: Attachment[],
    restoreOnError: boolean,
  ) {
    const operationId = this.props.operations.start(this.props.operationOwner);
    try {
      await this.props.compact(sessionId, instructions);
      this.finish(operationId);
      return !this.signal.aborted;
    } catch (error) {
      if (this.signal.aborted) {
        this.finish(operationId);
        return false;
      }
      this.reportError(error);
      this.finish(operationId);
      if (restoreOnError) this.props.restoreDraft(text, attachments);
      return false;
    }
  }

  private addPending(
    operationId: string,
    text: string,
    attachments: Attachment[],
    delivery: ConversationDelivery,
    renderUserMessageAsMarkdown: boolean,
    replacingEntryId?: string,
  ) {
    this.optimisticUserMessages.add(
      operationId,
      text,
      attachments,
      this.deliveryState(delivery),
      renderUserMessageAsMarkdown,
      replacingEntryId,
    );
  }

  /** A paused queue doesn't hold what the user sends, so only a busy agent makes it wait. */
  private pastPauseState() {
    if (!this.props.isStreaming()) return "sending";
    return this.props.canSteer() ? "steering" : "queued";
  }

  private deliveryState(delivery: ConversationDelivery) {
    if (delivery === "steer") return "steering";
    return delivery === "follow-up" || this.props.isStreaming() ? "queued" : "sending";
  }

  private finish(operationId: string) {
    this.props.operations.finish(operationId);
  }
}

type QueuedMessage = Pick<
  QueuedPrompt,
  "id" | "turnId" | "text" | "attachments" | "original" | "state"
>;

/** A message that only its queue row still describes, as the outbox would keep it. */
const confirmedMessage = (
  sessionId: string,
  clientId: string | undefined,
  { state, text, attachments, original }: QueuedMessage,
): OutgoingMessage => ({
  operation: state === "steering" ? "sessionChats.steer" : "sessionChats.followUp",
  sessionId,
  input: { clientId, text, attachments, ...(original ? { original } : null) },
});

/** Settles with the delivery, or rejects as soon as the person cancels it. */
const untilAborted = <A>(promise: Promise<A>, signal: AbortSignal) =>
  new Promise<A>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });

const attachmentsFromParts = (parts: readonly UiPart[]): Attachment[] =>
  parts.flatMap((part): Attachment[] => {
    if (part.kind === "annotation") return [{ kind: "annotation", annotations: part.annotations }];
    if (part.kind !== "attachment") return [];
    if (part.attachmentKind === "image" && part.data)
      return [{ kind: "image", name: part.name, mimeType: part.mediaType, data: part.data }];
    if (part.attachmentKind === "source" && part.location?.range?.end && part.location.path)
      return [
        {
          kind: "source",
          name: part.name,
          location: {
            path: part.location.path,
            range: {
              start: { line: part.location.range.start.line },
              end: { line: part.location.range.end.line },
            },
          },
        },
      ];
    if (
      part.attachmentKind === "browser" &&
      part.url &&
      part.tagName &&
      part.selector !== undefined &&
      part.outerHTML !== undefined &&
      part.browserText !== undefined
    )
      return [
        {
          kind: "browser",
          name: part.name,
          url: part.url,
          tagName: part.tagName,
          selector: part.selector,
          outerHTML: part.outerHTML,
          text: part.browserText,
        },
      ];
    const widgetItem = widgetItemFromPart(part);
    return widgetItem ? [widgetItem] : [];
  });
