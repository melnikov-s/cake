import { widgetItemFromPart } from "../../utils/widget-item-parts";
import { ArtifactPresentationContext } from "./context/ArtifactPresentationContext";
import type { ArtifactPresentationContext as ViewContext } from "../../contracts/artifacts/artifact-presentation-context";
import { Store, child, createStore, observable } from "r-state-tree";
import type { Attachment, UiPart } from "../../contracts/conversations/session-contract";
import { parseBuiltinCommand } from "../../contracts/conversations/session-contract";
import type { StoreEvent } from "../events/StoreEvent";
import { describeError } from "../lib/error-details";
import { OptimisticUserMessagesStore } from "./OptimisticUserMessagesStore";
import { TranscriptAttachmentImagesStore } from "./TranscriptAttachmentImagesStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import type { ReviewChatContext } from "../../contracts/reviews/review-chat-context";

/** Busy integrations queue follow-ups natively; steering interrupts the running turn. */
export type ConversationDelivery = "prompt" | "steer" | "follow-up";

export interface ConversationDeliveryInput {
  sessionId: string;
  text: string;
  attachments: Attachment[];
  delivery: ConversationDelivery;
  renderUserMessageAsMarkdown: boolean;
  presentationMode?: ProjectSessionPresentationMode;
  artifactPresentation?: ViewContext | null;
  reviewContext?: ReviewChatContext;
  selectedTodoId?: string | null;
  /** Captured once per input; implementation carries it through existing delivery, not a new queue. */
  responseMode?: ConversationResponseMode;
  /** Aborted when the person cancels a send that is taking too long. */
  signal?: AbortSignal;
  /** The optimistic row's id, which becomes the turn id of the stored input and its row. */
  clientId?: string;
  resumeQueue?: boolean;
}

/** After this long without an answer, the composer offers to cancel the send. */
export const DELIVERY_STALL_MS = 10_000;

export interface ConversationDeliveryStoreProps {
  sessionId(): string | undefined;
  canonicalParts(): UiPart[];
  isTurnSettled(turnId: string): boolean;
  captureReviewContext?(): ReviewChatContext | undefined;
  isStreaming(): boolean;
  hasQueuedOrActiveInput(): boolean;
  queuePaused(): boolean;
  deliver(input: ConversationDeliveryInput): Promise<boolean | void | { turnId: string }>;
  editMessage(
    input: Omit<ConversationDeliveryInput, "delivery"> & { entryId: string },
  ): Promise<void>;
  compact(sessionId: string, instructions?: string): Promise<void>;
  /** The session's integration defines this slash command, so it is ordinary input. */
  ownsCommand?(text: string): boolean;
  operations: SessionOperationCoordinatorStore;
  operationOwner: string;
  restoreDraft(text: string, attachments: readonly Attachment[]): void;
  replaceDraft(text: string, attachments: readonly Attachment[]): void;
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
  /** The send that has waited past DELIVERY_STALL_MS; the composer offers Cancel for it. */
  stalledOperationId: string | undefined;
  private stalledController: AbortController | undefined;
  /** Composer admissions behind prompt post-processing cannot overtake it. */
  private preparingAdmission: Promise<unknown> | undefined;
  private readonly preparingControllers = observable(new Map<string, AbortController>());

  @child
  get optimisticUserMessages(): OptimisticUserMessagesStore {
    return createStore(OptimisticUserMessagesStore, {
      canonicalParts: this.props.canonicalParts,
      isTurnSettled: this.props.isTurnSettled,
    });
  }

  @child
  get attachmentImages(): TranscriptAttachmentImagesStore {
    return createStore(TranscriptAttachmentImagesStore, { sessionId: this.props.sessionId });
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
    resumeQueue?: boolean,
    postProcessPrompt?: (signal: AbortSignal) => Promise<string>,
    selectedTodoId?: string | null,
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
    // A send accepted before a Pause must not undo it when cleanup completes.
    const resumeOnAdmission = Boolean(resumeQueue && (!preparing || paused));
    const state =
      delivery === "steer"
        ? "steering"
        : preparing && (paused || previous || this.props.hasQueuedOrActiveInput())
          ? "queued"
          : this.deliveryState(delivery);
    // Slash input can complete without creating any Pi transcript message.
    if (selectedTodoId || !text.startsWith("/")) {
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
              resumeQueue: resumeOnAdmission,
            }
          : undefined,
        selectedTodoId,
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
      selectedTodoId,
      signal: controller.signal,
      clientId: operationId,
      ...(resumeOnAdmission ? { resumeQueue: true } : null),
      presentationMode: this.props.presentationMode?.(),
    };
    if (!preparing) return this.admit(operationId, input, controller, restoreOnError);
    this.preparingControllers.set(operationId, controller);
    const pending = this.admit(
      operationId,
      input,
      controller,
      restoreOnError,
      state,
      previous,
      postProcessPrompt,
    ).finally(() => {
      if (this.preparingAdmission === pending) this.preparingAdmission = undefined;
    });
    this.preparingAdmission = pending;
    // The preview and its reserved admission ID already exist. The agent will only
    // receive the finalized input, after all earlier composer admissions settle.
    return postProcessPrompt ? { turnId: operationId } : pending;
  }

  private async admit(
    operationId: string,
    input: ConversationDeliveryInput,
    controller: AbortController,
    restoreOnError: boolean,
    previewState?: "sending" | "queued" | "steering",
    previous?: Promise<unknown>,
    postProcessPrompt?: (signal: AbortSignal) => Promise<string>,
  ): Promise<boolean | { turnId: string }> {
    let text = input.text;
    const { attachments } = input;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (previous) await previous;
      const signal = AbortSignal.any([this.signal, controller.signal]);
      if (signal.aborted) return false;
      if (postProcessPrompt) {
        try {
          const cleaned = (await untilAborted(postProcessPrompt(signal), signal)).trim();
          // Cleanup cannot turn a message into a command or erase a text-only send.
          if ((cleaned || attachments.length) && !/^[!/]/.test(cleaned)) text = cleaned;
        } catch {
          // Use the accepted raw draft if optional cleanup failed.
        }
      }
      if (signal.aborted) return false;
      if (previewState) this.optimisticUserMessages.finalize(operationId, text, previewState);
      this.preparingControllers.delete(operationId);
      stallTimer = setTimeout(() => {
        this.stalledOperationId = operationId;
        this.stalledController = controller;
      }, DELIVERY_STALL_MS);
      const delivered = await untilAborted(
        this.props.deliver({ ...input, text }),
        controller.signal,
      );
      if (delivered === false) {
        this.optimisticUserMessages.remove(operationId);
        this.finish(operationId);
        if (restoreOnError) this.props.restoreDraft(text, attachments);
        return false;
      }
      // Admission names the input. A slash or shell command does not take the sender's id.
      if (delivered && delivered !== true)
        this.optimisticUserMessages.confirm(operationId, delivered.turnId);
      this.finish(operationId);
      return !this.signal.aborted && (delivered ?? true);
    } catch (error) {
      if (this.signal.aborted) {
        this.finish(operationId);
        return false;
      }
      this.optimisticUserMessages.remove(operationId);
      // A send the person canceled is not a failure; its text simply returns to the composer.
      if (!controller.signal.aborted) this.reportError(error);
      this.finish(operationId);
      if (restoreOnError) this.props.restoreDraft(text, attachments);
      return false;
    } finally {
      if (this.preparingControllers.delete(operationId)) this.finish(operationId);
      clearTimeout(stallTimer);
      if (this.stalledOperationId === operationId) {
        this.stalledOperationId = undefined;
        this.stalledController = undefined;
      }
    }
  }

  /** Cancel a queue preview before any input has been submitted to the runtime. */
  cancelProcessingQueueEntry(id: string) {
    if (
      !this.optimisticUserMessages.queuedMessages.some(
        (entry) => entry.id === id && entry.processing,
      )
    )
      return false;
    const controller = this.preparingControllers.get(id);
    if (!controller) return false;
    controller.abort();
    this.preparingControllers.delete(id);
    this.optimisticUserMessages.remove(id);
    this.finish(id);
    return true;
  }

  /** Stops waiting for the stalled send and returns its text to the composer. */
  cancelStalledSend() {
    this.stalledController?.abort();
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
    try {
      const presentationMode = this.props.presentationMode?.();
      const responseMode = this.props.responseMode?.(true) ?? "text";
      await this.props.editMessage({
        sessionId,
        entryId,
        text,
        attachments,
        renderUserMessageAsMarkdown,
        responseMode,
        artifactPresentation: ArtifactPresentationContext.consume(this)?.capture(sessionId),
        ...(presentationMode === undefined ? null : { presentationMode }),
      });
      this.optimisticUserMessages.remove(operationId);
      this.finish(operationId);
      return true;
    } catch (error) {
      if (this.signal.aborted) {
        this.finish(operationId);
        return false;
      }
      this.optimisticUserMessages.remove(operationId);
      this.reportError(error);
      this.finish(operationId);
      this.props.replaceDraft(text, attachments);
      this.editingEntryId = entryId;
      return false;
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

  private deliveryState(delivery: ConversationDelivery) {
    if (delivery === "steer") return "steering";
    return delivery === "follow-up" || this.props.isStreaming() ? "queued" : "sending";
  }

  private finish(operationId: string) {
    this.props.operations.finish(operationId);
  }
}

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
