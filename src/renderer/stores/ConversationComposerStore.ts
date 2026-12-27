import { Store, child, computed, createStore } from "r-state-tree";
import type { Attachment, UiPart } from "../../contracts/conversations/session-contract";
import { parseBuiltinCommand } from "../../contracts/conversations/session-contract";
import { toolPruneUnsupportedMessage } from "../../contracts/project-sessions/session-compaction";
import { shouldRenderMarkdown } from "../../utils/markdown";
import type { StoreEvent } from "../events/StoreEvent";
import { describeError } from "../lib/error-details";
import { ComposerDraftStore } from "./ComposerDraftStore";
import {
  ConversationDeliveryStore,
  type ConversationDeliveryInput,
  type ConversationDeliveryStoreProps,
} from "./ConversationDeliveryStore";
import { PendingSessionDraftStore, type PendingSessionPrompt } from "./PendingSessionDraftStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { WorktreeDraftChoice } from "./WorktreeCreationStore";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import { PromptPostProcessingContext } from "./context/PromptPostProcessingContext";
import { ClientContext } from "./context/ClientContext";

export type ComposerDeliveryInput = ConversationDeliveryInput;

export interface ConversationComposerStoreProps extends Pick<
  ConversationDeliveryStoreProps,
  "captureReviewContext" | "ownsCommand" | "deliver" | "outgoing" | "editMessage"
> {
  projectPath?(): string | undefined;
  sessionId(): string | undefined;
  canonicalParts(): UiPart[];
  isTurnSettled(turnId: string): boolean;
  canSubmit(unselected?: boolean): boolean;
  isStreaming(): boolean;
  hasQueuedOrActiveInput(): boolean;
  queuePaused(): boolean;
  openCommandPane?(pane: "changelog" | "tree" | "resources"): Promise<void>;
  createSideChat?(prompt: string): Promise<boolean>;
  selectModel(value: string): Promise<boolean | void>;
  renameSession?(name: string): Promise<boolean | void>;
  supportsToolPrune(): boolean;
  toolPruneSession?(entryId: string): Promise<boolean>;
  compact(sessionId: string, instructions?: string): Promise<void>;
  scheduleMessage?(sessionId: string, args: string): Promise<boolean>;
  operations: SessionOperationCoordinatorStore;
  operationOwner: string;
  draftSessionPrompt?(sessionId: string): PendingSessionPrompt | undefined;
  isDeferredSession?(sessionId: string): boolean;
  createDraftSession?(
    sessionId: string,
    text: string,
    attachments: Attachment[],
  ): boolean | Promise<boolean | void>;
  updateDraftSession?(
    sessionId: string,
    text: string,
    attachments: Attachment[],
  ): boolean | Promise<boolean | void>;
  activateDraftSession?(sessionId: string): PendingSessionPrompt | undefined;
  activateSavedDraftSession?(choice?: WorktreeDraftChoice): Promise<boolean>;
  applyGeneratedDraftName?(sessionId: string, title: string): void;
  configureDraftActivation?(choice: WorktreeDraftChoice): void;
  sessionCreationChoice?(): WorktreeDraftChoice;
  editorText?(entryId: string): string | undefined;
  presentationMode?(): ProjectSessionPresentationMode;
  responseMode?(edit?: boolean): ConversationResponseMode;
}

/** Coordinates draft, queue, pending-session, command, and delivery composer capabilities. */
export class ConversationComposerStore extends Store<ConversationComposerStoreProps> {
  private commandError: string | undefined;
  private commandErrorDetails: string | undefined;

  @child
  get draftStore(): ComposerDraftStore {
    return createStore(ComposerDraftStore, { projectPath: this.props.projectPath });
  }

  @child
  get deliveryStore(): ConversationDeliveryStore {
    return createStore(ConversationDeliveryStore, {
      sessionId: this.props.sessionId,
      canonicalParts: this.props.canonicalParts,
      isTurnSettled: this.props.isTurnSettled,
      captureReviewContext: this.props.captureReviewContext,
      isStreaming: this.props.isStreaming,
      hasQueuedOrActiveInput: this.props.hasQueuedOrActiveInput,
      queuePaused: this.props.queuePaused,
      deliver: this.props.deliver,
      outgoing: this.props.outgoing,
      editMessage: this.props.editMessage,
      compact: this.props.compact,
      ownsCommand: this.props.ownsCommand,
      operations: this.props.operations,
      operationOwner: this.props.operationOwner,
      restoreDraft: (text, attachments) => this.draftStore.restoreAfterFailure(text, attachments),
      replaceDraft: (text, attachments) => this.draftStore.restore(text, attachments),
      hasDraft: () => this.draftStore.hasContent,
      requestFocus: () => this.draftStore.requestFocus(),
      editorText: this.props.editorText,
      presentationMode: this.props.presentationMode,
      responseMode: this.props.responseMode,
    });
  }

  @child
  get pendingSessionDraftStore(): PendingSessionDraftStore {
    return createStore(PendingSessionDraftStore, {
      sessionId: this.props.sessionId,
      prompt: this.props.draftSessionPrompt,
      isDeferred: this.props.isDeferredSession,
      create: this.props.createDraftSession,
      update: this.props.updateDraftSession,
      activate: this.props.activateDraftSession,
      applyGeneratedName: this.props.applyGeneratedDraftName,
      configureActivation: this.props.configureDraftActivation,
      creationChoice: this.props.sessionCreationChoice,
    });
  }

  @computed
  get parts() {
    return this.pendingSessionDraftStore.parts() ?? this.deliveryStore.parts;
  }

  get error() {
    return this.commandError ?? this.deliveryStore.error ?? this.draftStore.error;
  }

  get errorDetails() {
    return (
      this.commandErrorDetails ?? this.deliveryStore.errorDetails ?? this.draftStore.errorDetails
    );
  }

  get editingMessage() {
    return Boolean(this.deliveryStore.editingEntryId || this.pendingSessionDraftStore.editing);
  }

  async submit(
    deliveryOverride?: "steer",
    renderUserMessageAsMarkdown = false,
    onSubmitted?: () => void,
    resumeQueue?: boolean,
    postProcessPrompt = false,
    selectedTodoId?: string | null,
    unselected?: boolean,
  ) {
    if (!this.props.canSubmit(unselected)) return;
    this.clearError();
    const text = this.draftStore.text.trim();
    const attachments = this.draftStore.submissionAttachments;

    // Side-chat commands must never become a saved draft or an assistant prompt,
    // including in staged or unsupported conversations.
    if (this.builtinCommand(text)?.name === "sidechat") {
      const commandResult = await this.dispatchApplicationCommand(text);
      if (commandResult.handled) return commandResult.result;
    }

    if (this.pendingSessionDraftStore.editing) {
      if (!(await this.pendingSessionDraftStore.update(text, attachments))) return false;
      const choice = this.props.sessionCreationChoice?.() ?? { kind: "draft" as const };
      if (choice.kind !== "draft") return this.activateDraftSession(choice);
      this.draftStore.clear();
      this.props.configureDraftActivation?.({ kind: "current" });
      return true;
    }
    if (this.pendingSessionDraftStore.shouldCreate) {
      const created = await this.pendingSessionDraftStore.create(text, attachments);
      if (created) this.draftStore.clear();
      return created;
    }
    if (this.isApplicationCommand(text)) {
      const commandResult = await this.dispatchApplicationCommand(text);
      if (commandResult.handled) return commandResult.result;
    }

    const sessionId = this.props.sessionId();
    if (!sessionId) return;
    const editingEntryId = this.deliveryStore.editingEntryId;
    if (editingEntryId) {
      this.deliveryStore.cancelEdit();
      this.draftStore.clear();
      return this.deliveryStore.sendEdit(
        editingEntryId,
        text,
        attachments,
        renderUserMessageAsMarkdown,
      );
    }
    if (text || attachments.length) {
      this.draftStore.clearForSubmit();
      const delivery = this.deliveryStore.send(
        text,
        attachments,
        deliveryOverride ?? "prompt",
        true,
        renderUserMessageAsMarkdown,
        resumeQueue,
        postProcessPrompt &&
          text &&
          !/^[!/]/.test(text) &&
          PromptPostProcessingContext.consume(this)?.()
          ? (signal) => ClientContext.consume(this)!.workspaces.postProcessPrompt(text, { signal })
          : undefined,
        selectedTodoId,
      );
      onSubmitted?.();
      return delivery;
    }
  }

  async activateDraftSession(choice?: WorktreeDraftChoice): Promise<boolean> {
    if (this.props.activateSavedDraftSession && this.pendingSessionDraftStore.prompt) {
      this.clearError();
      return this.props.activateSavedDraftSession(choice);
    }
    const staged = this.pendingSessionDraftStore.takeForActivation(choice);
    if (!staged) return false;
    this.draftStore.restore(staged.text, staged.attachments);
    return (await this.submit(undefined, shouldRenderMarkdown(staged.text))) !== false;
  }

  cancelDraftEdit() {
    if (!this.pendingSessionDraftStore.cancelEdit()) return;
    this.draftStore.clear();
  }

  beginEditMessage(entryId: string) {
    const staged = this.pendingSessionDraftStore.beginEdit(entryId);
    if (staged) {
      this.draftStore.restore(staged.text, staged.attachments);
      this.draftStore.requestFocus();
      return false;
    }
    return this.deliveryStore.beginEditMessage(entryId);
  }

  receive(event: StoreEvent) {
    this.deliveryStore.receive(event);
  }

  reportError(error: unknown, context?: string) {
    const described = describeError(error, context);
    this.commandError = described.message;
    this.commandErrorDetails = described.details;
  }

  private clearError() {
    this.commandError = undefined;
    this.commandErrorDetails = undefined;
    this.deliveryStore.clearError();
    this.draftStore.clearError();
  }

  /** An integration's own command wins over a Cake command with the same name. */
  private builtinCommand(text: string) {
    return this.props.ownsCommand?.(text) ? undefined : parseBuiltinCommand(text);
  }

  private isApplicationCommand(text: string) {
    if (this.props.ownsCommand?.(text)) return false;
    const command = text.toLocaleLowerCase();
    if (command === "/tree" || command === "/resources" || command === "/changelog") return true;
    const name = this.builtinCommand(text)?.name;
    return (
      name === "toolprune" ||
      name === "model" ||
      name === "name" ||
      (name === "schedule" && Boolean(this.props.scheduleMessage))
    );
  }

  private async dispatchApplicationCommand(
    text: string,
  ): Promise<{ handled: false } | { handled: true; result: boolean | void }> {
    const command = text.toLocaleLowerCase();
    if (
      this.props.openCommandPane &&
      (command === "/tree" || command === "/resources" || command === "/changelog")
    ) {
      this.draftStore.setText("");
      await this.props.openCommandPane(
        command === "/tree" ? "tree" : command === "/changelog" ? "changelog" : "resources",
      );
      return { handled: true, result: true };
    }
    const builtin = this.builtinCommand(text);
    if (builtin?.name === "toolprune") {
      if (!this.props.supportsToolPrune()) {
        this.reportError(new Error(toolPruneUnsupportedMessage));
        return { handled: true, result: false };
      }
      const assistantPart = this.props
        .canonicalParts()
        .findLast(
          (part) =>
            part.kind === "text" &&
            part.role === "assistant" &&
            part.status !== "streaming" &&
            Boolean(part.entryId),
        );
      const entryId = assistantPart?.kind === "text" ? assistantPart.entryId : undefined;
      if (!entryId) {
        this.reportError(new Error("Tool pruning requires a completed assistant response"));
        return { handled: true, result: false };
      }
      // Capture and consume one complete input before navigation. The text-only
      // tool-prune API must not deliver the continuation without its attachments.
      const attachments = this.draftStore.submissionAttachments;
      const outbox = ClientContext.consume(this)?.outbox;
      const heldId = crypto.randomUUID();
      const sessionId = this.props.sessionId();
      this.draftStore.clearForSubmit();
      if (sessionId)
        outbox?.hold(
          heldId,
          { operation: "sessionChats.prompt", sessionId, input: { text, attachments } },
          "return",
        );
      const pruned = await this.props.toolPruneSession?.(entryId).finally(() => {
        // The transcript the text continues from may be gone, so it is not sent unseen.
        if (this.signal.aborted) outbox?.abandon(heldId);
        else outbox?.release(heldId);
      });
      if (!pruned) {
        if (!this.signal.aborted && sessionId)
          this.deliveryStore.giveBack(heldId, {
            operation: "sessionChats.prompt",
            sessionId,
            input: { text, attachments },
          });
        return { handled: true, result: false };
      }
      if (this.signal.aborted) return { handled: true, result: false };
      const continuation = builtin.args.trim();
      const result =
        continuation || attachments.length
          ? await this.deliveryStore.send(
              continuation,
              attachments,
              "prompt",
              true,
              shouldRenderMarkdown(continuation),
            )
          : true;
      return { handled: true, result: result !== false };
    }
    if (builtin?.name === "sidechat") {
      if (!this.props.createSideChat) {
        this.reportError(new Error("Side chats are unavailable in this conversation"));
        return { handled: true, result: false };
      }
      const sessionId = this.props.sessionId();
      if (!sessionId || this.props.isDeferredSession?.(sessionId)) {
        this.reportError(new Error("Side chats require an existing conversation"));
        return { handled: true, result: false };
      }
      if (
        this.draftStore.attachments.length ||
        this.draftStore.annotationDraft.annotations.length
      ) {
        this.reportError(new Error("Remove attachments before using /sidechat"));
        return { handled: true, result: false };
      }
      try {
        const created = await this.props.createSideChat(builtin.args.trim());
        if (created && this.draftStore.text.trim() === text) this.draftStore.setText("");
        if (!created) this.reportError(new Error("Could not create side chat"));
        return { handled: true, result: created };
      } catch (error) {
        if (!this.signal.aborted) this.reportError(error);
        return { handled: true, result: false };
      }
    }
    if (builtin?.name === "model") {
      if (builtin.args.indexOf("/") < 1) {
        this.reportError(new Error("Usage: /model <provider/model>"));
        return { handled: true, result: false };
      }
      const selected = (await this.props.selectModel(builtin.args)) !== false;
      if (selected && this.draftStore.text.trim() === text) this.draftStore.setText("");
      return { handled: true, result: selected };
    }
    if (builtin?.name === "name") {
      if (!builtin.args.trim()) {
        this.reportError(new Error("Usage: /name <title>"));
        return { handled: true, result: false };
      }
      try {
        const renamed = this.props.renameSession
          ? (await this.props.renameSession(builtin.args.trim())) !== false
          : false;
        if (renamed && this.draftStore.text.trim() === text) this.draftStore.setText("");
        return { handled: true, result: renamed };
      } catch (error) {
        if (!this.signal.aborted) this.reportError(error);
        return { handled: true, result: false };
      }
    }
    if (builtin?.name === "schedule" && this.props.scheduleMessage) {
      if (this.draftStore.submissionAttachments.length) {
        this.reportError(new Error("Remove attachments before using /schedule"));
        return { handled: true, result: false };
      }
      const sessionId = this.props.sessionId();
      if (!sessionId || this.props.isDeferredSession?.(sessionId)) {
        this.reportError(new Error("Scheduling requires an existing conversation"));
        return { handled: true, result: false };
      }
      try {
        const scheduled = await this.props.scheduleMessage(sessionId, builtin.args);
        if (scheduled && !this.signal.aborted) this.draftStore.setText("");
        return { handled: true, result: scheduled && !this.signal.aborted };
      } catch (error) {
        if (!this.signal.aborted) this.reportError(error);
        return { handled: true, result: false };
      }
    }
    return { handled: false };
  }
}
