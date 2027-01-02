import { Store, batch, child, createStore, effect as reactiveEffect } from "r-state-tree";
import type { Conversation } from "../models/Conversation";
import {
  isIntegrationSlashCommand,
  type ModelPreset,
  type ConversationSnapshot,
  type UiPart,
} from "../../contracts/conversations/session-contract";
import type { ComposerDeliveryInput } from "./ConversationComposerStore";
import type { ReviewChatContext } from "../../contracts/reviews/review-chat-context";
import { isPermanentChatId } from "../../contracts/cake-chats/cake-chat-identity";
import type { StoreEvent } from "../events/StoreEvent";
import {
  ConversationComposerStore,
  type ConversationComposerStoreProps,
} from "./ConversationComposerStore";
import { ChatConfigurationStore, type ChatConfigurationStoreProps } from "./ChatConfigurationStore";
import { outgoingAttachments } from "./ComposerDraftStore";
import { ChatStore, type ChatStoreProps, type QueuedPrompt } from "./ChatStore";
import { queuedPrompts } from "../lib/queued-prompts";
import { ConversationInterviewStore } from "./ConversationInterviewStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import { SideChatStore, type SideChatTabNavigation } from "./SideChatStore";
import { ContextInspectorStore } from "./ContextInspectorStore";
import { ScheduleMessageStore } from "./ScheduleMessageStore";
import type { EphemeralInstructionChange } from "../../contracts/cake-chats/ephemeral-instructions";
import type { ScheduledMessageCapabilities } from "./ScheduledMessageInteractionStore";
import { queuedMessage, sessionMessage } from "../client/outbox-message";
import { ClientContext } from "./context/ClientContext";
import { sharedRunOf } from "../../contracts/conversations/shared-run";
import { imageInputUnsupportedMessage } from "../../contracts/models/model-input";
import { HostConnectionContext } from "./context/HostConnectionContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";
import { isBackgroundActivity } from "../lib/session-activity";
import type { SubmitProblem } from "./SubmitProblem";

type ComposerCapabilities = Omit<
  ConversationComposerStoreProps,
  | "sessionId"
  | "canonicalParts"
  | "isTurnSettled"
  | "isTurnActive"
  | "canSubmit"
  | "isStreaming"
  | "hasQueuedOrActiveInput"
  | "queuePaused"
  | "canSteer"
  | "selectModel"
  | "operations"
  | "operationOwner"
  | "deliver"
  | "editMessage"
  | "compact"
  | "ownsCommand"
  | "outgoing"
  | "supportsToolPrune"
  | "scheduleMessage"
>;

type ConfigurationCapabilities = Omit<
  ChatConfigurationStoreProps,
  | "session"
  | "operations"
  | "operationOwner"
  | "presets"
  | "openPresetSettings"
  | "setConfiguration"
  | "setModel"
  | "setThinkingLevel"
  | "setFastMode"
>;

interface ConversationChatCapabilities {
  openSubject?: ChatStoreProps["openSubject"];
  canReplyToTodo?(id: string): boolean;
  sendQueuedToSideChat?(sessionId: string, partId: string): Promise<void>;
  contextUsage?: boolean;
  estimatedContextUsage?: boolean;
  history?: ChatStoreProps["history"];
  projectChatScrollNavigator?: ChatStoreProps["projectChatScrollNavigator"];
  commands(): ConversationSnapshot["commands"];
  placeholder(): string;
  inputLabel(): string;
  /** Kind-specific context shown ahead of the transcript, such as a Discussion anchor. */
  leadingParts?(): UiPart[];
  suggestFiles?(prefix: string): ReturnType<NonNullable<ChatStoreProps["suggestFiles"]>>;
  scheduledMessages?: ScheduledMessageCapabilities;
  conversationMode?: ChatStoreProps["conversationMode"];
  /** Hidden for a conversation whose model is fixed by its kind. */
  modelPickerVisible?(): boolean;
  fallbackError?(): { message?: string; details?: string };
  /** Kind-specific answer to whether the messages are there, such as for an unsent chat. */
  messagesArrived?(): boolean;
  /** Repeats what the kind does to open a conversation, besides reading its messages. */
  reopen?(): void;
}

export interface ConversationSessionStoreProps {
  sessionId: string;
  model: Conversation;
  operations: SessionOperationCoordinatorStore;
  /** Kind-specific reason that this conversation cannot send. */
  submitProblem?(unselected?: boolean): SubmitProblem | undefined;
  /** Creates the kind-specific runtime profile for a not-yet-materialized session. */
  startSession?(input: ComposerDeliveryInput): Promise<boolean>;
  /**
   * This window started the session and may have to create its runtime again: without a transcript,
   * as after only a slash command, the server finds no session.
   */
  createsRuntime?(): boolean;
  /** Restores and assembles an existing runtime before a shared conversation command. */
  ensureSessionActive(): boolean | Promise<boolean>;
  composer: ComposerCapabilities;
  composerContext?(): ReviewChatContext | undefined;
  configuration: ConfigurationCapabilities;
  chat: ConversationChatCapabilities;
  sideChatTabs?: SideChatTabNavigation;
  modelPresets(): readonly ModelPreset[];
  openModelPresetSettings(): void;
}

/** Owns the common active-conversation children and wiring for one primary Cake session. */
export class ConversationSessionStore extends Store<ConversationSessionStoreProps> {
  constructor(props: ConversationSessionStore["props"]) {
    super(props);
    this.effect(() => () => {
      props.operations.reset(this.composerOperationOwner);
      props.operations.reset(this.configurationOperationOwner);
    });
    this.reaction(
      () => props.model.parts.length === 0,
      (empty) => {
        if (empty) this.forgetTranscript();
      },
    );
    // A Stop pressed while a send still awaits admission applies to that send's turn once the
    // backend admits it, and is then forgotten: it never carries over to a later turn.
    this.reaction(
      () => this.composerStore.deliveryStore.activeOperations.length === 0,
      (settled) => {
        if (!settled || !this.stopBeforeAdmission) return;
        this.stopBeforeAdmission = false;
        void this.chatStore.sharedRunPrompt.attempt("stop", (confirmSharedRun) =>
          this.requestStop(confirmSharedRun),
        );
      },
    );
  }

  private stopBeforeAdmission = false;

  /** Nothing renders an unloaded chat, and an unobserved computed holds its last value until
   * it is read again. */
  private forgetTranscript() {
    void this.chatStore.transcriptParts;
    void this.chatStore.transcriptInteraction.resultMessage;
  }

  get client() {
    return ClientContext.consume(this)!;
  }

  get sessionId() {
    return this.props.sessionId;
  }

  private changeEphemeralInstructions(change: EphemeralInstructionChange) {
    return this.client.cakeChats.changeEphemeralInstructions(
      { sessionId: this.sessionId, change },
      { signal: this.signal },
    );
  }

  get model() {
    return this.props.model;
  }

  get streaming() {
    return this.model.streaming;
  }

  private get waitsForBackground() {
    const metadata = SessionMetadataContext.consume(this);
    return (
      isBackgroundActivity(metadata?.sessionActivity(this.sessionId)) &&
      metadata?.canStop(this.sessionId) === true
    );
  }

  private get composerOperationOwner() {
    return `session-chat-composer:${this.sessionId}`;
  }

  private get configurationOperationOwner() {
    return `session-chat-configuration:${this.sessionId}`;
  }

  /** The only thing besides an empty composer that stops a send. */
  get submitProblem(): SubmitProblem | undefined {
    return this.findSubmitProblem();
  }

  private findSubmitProblem(unselected = false): SubmitProblem | undefined {
    const problem = this.props.submitProblem?.(unselected);
    if (problem) return problem;
    const configuration = this.configurationStore;
    if (configuration.needsModelSelection)
      return {
        message: configuration.modelProblem ?? "Choose a model before sending.",
        shown: configuration.modelProblem !== undefined,
      };
    if (configuration.integrationStatus)
      return { message: configuration.pickerError ?? "Checking the session integration." };
    if (
      !configuration.supportsQueue &&
      !(this.streaming && configuration.supportsSteering) &&
      (this.streaming ||
        this.model.activeTurnIds.length ||
        this.composerStore.deliveryStore.activeOperations.length)
    )
      return { message: "This integration cannot queue messages. Wait for the current answer." };
    if (
      !configuration.supportsAttachments &&
      this.composerStore.draftStore.submissionAttachments.length
    )
      return { message: "This integration does not support attachments. Remove them to send." };
    return undefined;
  }

  get canSubmit() {
    return this.maySubmit();
  }

  private maySubmit(unselected = false) {
    return !this.findSubmitProblem(unselected) && this.composerStore.draftStore.hasContent;
  }

  @child
  get composerStore(): ConversationComposerStore {
    return createStore(ConversationComposerStore, {
      ...this.props.composer,
      sessionId: () => this.sessionId,
      scheduleMessage: this.props.chat.scheduledMessages
        ? (args) => this.scheduleMessageStore.command(args)
        : undefined,
      addInstruction: isPermanentChatId(this.sessionId)
        ? (text) => this.changeEphemeralInstructions({ _tag: "Add", text })
        : undefined,
      deliver: (input) => this.deliver(input),
      outgoing: (input) => {
        return {
          message: queuedMessage(
            { ...input, attachments: outgoingAttachments(input.attachments) },
            this.admissionDelivery(input),
          ),
          // Only this page knows where its first message was going to start the session.
          held: this.startsOnSend ? "return" : "send",
        };
      },
      captureReviewContext: this.props.composerContext,
      editMessage: (input) =>
        this.withActiveSession(() =>
          this.client.sessionChats.editMessage(input, { signal: this.signal }),
        ),
      compact: (sessionId, instructions) =>
        this.withActiveSession(async () => {
          await this.client.sessionChats.compact(
            { sessionId, instructions },
            { signal: this.signal },
          );
        }),
      ownsCommand: (text) => {
        const name = /^\/(\S+)/.exec(text)?.[1]?.toLocaleLowerCase();
        return this.props.chat
          .commands()
          .some(
            (command) =>
              isIntegrationSlashCommand(command) && command.name.toLocaleLowerCase() === name,
          );
      },
      supportsToolPrune: () => this.configurationStore.supportsToolPrune,
      canonicalParts: () => this.model.uiParts,
      isTurnSettled: (turnId) => this.model.settledTurns.some((turn) => turn.turnId === turnId),
      isTurnActive: (turnId) => this.model.activeTurnIds.includes(turnId),
      canSubmit: (unselected) => this.maySubmit(unselected),
      isStreaming: () => this.streaming,
      hasQueuedOrActiveInput: () =>
        this.streaming ||
        this.model.activeTurnIds.length > 0 ||
        this.runtimeQueuedPrompts.length > 0,
      queuePaused: () => this.model.queuePaused,
      canSteer: () => this.configurationStore.supportsSteering,
      selectModel: async (value) => {
        await this.configurationStore.selectModel(value);
        return !this.signal.aborted && !this.configurationStore.error;
      },
      operations: this.props.operations,
      operationOwner: this.composerOperationOwner,
    });
  }

  @child
  get configurationStore(): ChatConfigurationStore {
    return createStore(ChatConfigurationStore, {
      ...this.props.configuration,
      session: () => this.model,
      setConfiguration: (configuration, stopWork) =>
        this.configureActiveSession(() =>
          this.client.sessionChats.applyConfiguration(
            { sessionId: this.sessionId, configuration, ...(stopWork && { stopWork }) },
            { signal: this.signal },
          ),
        ),
      setModel: (provider, modelId, stopWork) =>
        this.configureActiveSession(() =>
          this.client.sessionChats.setModel(
            { sessionId: this.sessionId, provider, modelId, ...(stopWork && { stopWork }) },
            { signal: this.signal },
          ),
        ),
      setThinkingLevel: (level) =>
        this.configureActiveSession(() =>
          this.client.sessionChats.setThinkingLevel(
            { sessionId: this.sessionId, level },
            { signal: this.signal },
          ),
        ),
      setFastMode: (enabled) =>
        this.configureActiveSession(() =>
          this.client.sessionChats.setFastMode(
            { sessionId: this.sessionId, enabled },
            { signal: this.signal },
          ),
        ),
      permanentChat: isPermanentChatId(this.sessionId),
      operations: this.props.operations,
      operationOwner: this.configurationOperationOwner,
      presets: this.props.modelPresets,
      openPresetSettings: this.props.openModelPresetSettings,
    });
  }

  @child
  get scheduleMessageStore(): ScheduleMessageStore {
    return createStore(ScheduleMessageStore, {
      sessionId: this.sessionId,
      directory: () => this.props.composer.projectPath?.(),
      presets: () => {
        const presets = this.props.modelPresets();
        const { integration } = this.configurationStore;
        return isPermanentChatId(this.sessionId)
          ? presets
          : presets.filter((preset) => (preset.integration ?? "pi") === integration);
      },
    });
  }

  @child
  get contextInspectorStore(): ContextInspectorStore {
    return createStore(ContextInspectorStore, {
      sessionId: this.sessionId,
      chat: () => ({
        parts: this.model.uiParts,
        ...(this.model.usage ? { usage: this.model.usage } : null),
        ...(this.model.model ? { model: this.model.model } : null),
      }),
      isPending: () => this.props.configuration.deferredNewSession?.() ?? false,
    });
  }

  @child
  get interviewStore(): ConversationInterviewStore {
    return createStore(ConversationInterviewStore, {
      sessionId: this.sessionId,
      parts: () => this.model.uiParts,
      isStreaming: () => this.streaming,
      operations: this.props.operations,
    });
  }

  @child
  get sideChatStore(): SideChatStore {
    return createStore(SideChatStore, {
      sessionId: this.sessionId,
      tabs: this.props.sideChatTabs,
      onClose: () => this.composerStore.draftStore.requestFocus(),
    });
  }

  @child
  get chatStore(): ChatStore {
    const capabilities = this.props.chat;
    const durable = isPermanentChatId(this.sessionId);
    return createStore(ChatStore, {
      id: () => this.sessionId,
      retainTranscript: () => this.model.retainTranscript(),
      retainComposer: () => this.composerStore.deliveryStore.retainComposer(),
      parts: () =>
        capabilities.leadingParts
          ? [...capabilities.leadingParts(), ...this.composerStore.parts]
          : this.composerStore.parts,
      attachmentImages: () => this.composerStore.deliveryStore.attachmentImages,
      streaming: () => this.streaming,
      composerDraft: () => this.composerStore.draftStore,
      draft: () => this.composerStore.draftStore.text,
      setDraft: (value) => this.composerStore.draftStore.setText(value),
      submitting: () =>
        this.composerStore.deliveryStore.sendingNow || this.model.activeTurnIds.length > 0,
      turnActive: () => this.model.activeTurnIds.length > 0,
      sendStalled: () => this.composerStore.deliveryStore.sendStalled,
      takeBackMessage: (id) => void this.composerStore.deliveryStore.takeBack(id),
      cancelStalledSend: () => this.composerStore.deliveryStore.cancelStalledSend(),
      configuration: () => this.configurationStore,
      commands: capabilities.commands,
      placeholder: capabilities.placeholder,
      openSubject: capabilities.openSubject,
      inputLabel: capabilities.inputLabel,
      canSubmit: (_draft, unselected) => this.maySubmit(unselected),
      submitProblem: () => this.submitProblem,
      submit: (_draft, options) =>
        this.composerStore.submit(
          options?.steer ? "steer" : undefined,
          options?.renderUserMessageAsMarkdown ?? false,
          options?.onSubmitted,
          options?.skipPausedQueue,
          options?.postProcessPrompt,
          options?.subject,
          options?.unselected,
        ),
      userMessagePresentation: {
        setMarkdown: (entryId, renderAsMarkdown) =>
          this.client.sessionChats.setUserMessageMarkdown(
            { sessionId: this.sessionId, entryId, renderAsMarkdown },
            { signal: this.signal },
          ),
      },
      // Durable supports saved display preferences, not transcript rewriting.
      editLastUserMessage: durable
        ? undefined
        : (entryId) => this.composerStore.beginEditMessage(entryId),
      sendQueuedToSideChat: capabilities.sendQueuedToSideChat
        ? async (partId) => {
            try {
              await capabilities.sendQueuedToSideChat?.(this.sessionId, partId);
            } catch (error) {
              if (!this.signal.aborted) this.composerStore.reportError(error, "Queued message");
            }
          }
        : undefined,
      editingMessage: () => this.composerStore.editingMessage,
      abort: (confirmSharedRun) => this.abort(confirmSharedRun),
      stopsAfterStep: () => (this.streaming ? this.model.stopsAfterStep : undefined),
      stopAfterStep: (stop, confirmSharedRun) => this.stopAfterStep(stop, confirmSharedRun),
      waitsForBackground: () => this.waitsForBackground,
      attachments: () => this.composerStore.draftStore.visibleAttachments,
      addPastedImages: (files) => this.composerStore.draftStore.addPastedImages(files),
      rejectImages: () =>
        this.composerStore.draftStore.reportError(new Error(imageInputUnsupportedMessage)),
      addPastedText: (text) => this.composerStore.draftStore.addPastedText(text),
      removeAttachment: (index) => this.composerStore.draftStore.removeAttachment(index),
      annotations: () => this.composerStore.draftStore.annotationDraft.annotations,
      addReplyContext: (name, text, id) =>
        this.composerStore.draftStore.addReplyContext(
          name,
          text,
          id && capabilities.canReplyToTodo?.(id) !== false
            ? { sessionId: this.sessionId, id }
            : undefined,
        ),
      addAnnotation: (annotation) => this.composerStore.draftStore.annotationDraft.add(annotation),
      updateAnnotation: (id, update) =>
        this.composerStore.draftStore.annotationDraft.update(id, update),
      removeAnnotation: (id) => this.composerStore.draftStore.annotationDraft.remove(id),
      sendAnnotation: (annotation, subject) =>
        void this.composerStore.sendAnnotation(annotation, subject),
      suggestFiles: capabilities.suggestFiles,
      focusRequestRevision: () => this.composerStore.draftStore.focusRequestRevision,
      focusRequestIsExplicit: () => this.composerStore.draftStore.focusRequestIsExplicit,
      history: capabilities.history,
      projectChatScrollNavigator: capabilities.projectChatScrollNavigator,
      usage: () => this.model.usage,
      contextInspector: capabilities.contextUsage ? this.contextInspectorStore : undefined,
      estimatedContextUsage: capabilities.estimatedContextUsage,
      promptCacheModel: () =>
        this.model.model
          ? { provider: this.model.model.provider, modelId: this.model.model.modelId }
          : undefined,
      queuedPrompts: () => this.visibleQueuedPrompts,
      queuePaused: () => this.model.queuePaused,
      setQueuePaused: (paused) => this.setQueuePaused(paused),
      steerQueuedPrompt: (id) => this.editRuntimeQueuedPrompt(id, "steer"),
      stopAndSendQueuedPrompt: (id, confirmSharedRun) =>
        this.stopAndSendQueuedPrompt(id, confirmSharedRun),
      reorderQueuedPrompt: (id, position) => this.reorderQueuedPrompt(id, position),
      editQueuedPrompt: (id, text) => this.editQueuedPrompt(id, text),
      removeQueuedPrompt: (id) => {
        const { deliveryStore } = this.composerStore;
        if (deliveryStore.optimisticUserMessages.queuedMessages.some((entry) => entry.id === id))
          return void deliveryStore.takeBack(id);
        const entry = this.runtimeQueuedPrompts.find((item) => item.id === id);
        const remove = () => this.editRuntimeQueuedPrompt(id, "remove");
        // Commands, reports and schedules are not text the user can get back.
        void (entry?.editable ? deliveryStore.takeBackQueued(entry, remove) : remove());
      },
      withdrawQueuedPrompt: async (entry) => {
        // A Pi display row can be reused by an equal successor. Never resolve it
        // again after the checkpoint or send its occurrence as the withdrawal key.
        const partId =
          this.configurationStore.integration === "pi" && !this.configurationStore.permanentChat
            ? entry.itemId
            : entry.turnId;
        if (!partId) throw new Error("That queued message has no stable identity.");
        await this.client.sessionChats.removeQueuedMessage(
          { sessionId: this.sessionId, partId },
          { signal: this.signal },
        );
      },
      scheduledMessages: capabilities.scheduledMessages && {
        ...capabilities.scheduledMessages,
        modelName: (model) =>
          this.props.modelPresets().find(({ id }) => id === model.preset?.id)?.name,
      },
      ephemeralInstructions: isPermanentChatId(this.sessionId)
        ? {
            items: () => this.model.ephemeralInstructions,
            change: (change) => this.changeEphemeralInstructions(change),
          }
        : undefined,
      scheduleMessage: this.scheduleMessageStore,
      conversationMode: capabilities.conversationMode,
      modelPickerVisible: capabilities.modelPickerVisible,
      hideThinking: () => Boolean(this.model.piSettings?.hideThinkingBlock),
      error: () => this.error,
      opening: this,
    });
  }

  /** Nothing to show: no messages from Cake, and none of the user's own that wait to be sent. */
  private get messagesMissing() {
    const { model } = this;
    const arrived =
      this.props.chat.messagesArrived?.() ?? (model.transcriptCurrent || model.sessionFile !== "");
    return (
      !arrived && this.chatStore.parts.length === 0 && this.chatStore.queuedPrompts.length === 0
    );
  }

  private get openingError() {
    return this.composerStore.error ?? this.model.observationError;
  }

  get messagesLoading() {
    return this.openingError === undefined && this.messagesMissing;
  }

  get openingFailed() {
    return this.openingError !== undefined && this.messagesMissing;
  }

  /** The user asks again for messages that did not come. */
  retryOpening() {
    batch(() => {
      this.composerStore.clearError();
      this.model.observationError = undefined;
      this.model.transcriptRequest += 1;
    });
    this.props.chat.reopen?.();
  }

  get error() {
    const fallback = this.props.chat.fallbackError?.();
    const message = this.composerStore.error ?? this.configurationStore.error ?? fallback?.message;
    const details =
      this.composerStore.errorDetails ?? this.configurationStore.errorDetails ?? fallback?.details;
    if (message === undefined && this.model.observationError)
      return {
        title: this.model.uiParts.length ? "This chat is not up to date" : "Could not open chat",
        message: this.model.observationError,
      };
    return { message, details };
  }

  receive(event: StoreEvent) {
    if (event.type === "interview-requested") this.interviewStore.receive(event);
    else if (event.type === "interview-closed") this.interviewStore.close(event);
    else this.composerStore.receive(event);
  }

  private get runtimeQueuedPrompts(): QueuedPrompt[] {
    return queuedPrompts(
      this.model.parts.map((part) => part.value),
      this.sessionId,
    );
  }

  private get visibleQueuedPrompts(): QueuedPrompt[] {
    const pending = this.composerStore.deliveryStore.optimisticUserMessages.queuedMessages.map(
      (entry) => ({ ...entry, pending: true }),
    );
    // What the user sends past a paused queue goes ahead of the messages that it holds.
    const priorityIndex = this.model.queuePaused
      ? pending.findIndex((entry) => entry.skipPausedQueue)
      : -1;
    const priority = priorityIndex < 0 ? [] : pending.splice(priorityIndex, 1);
    // A message that the user cancels says so, also once Cake shows it in its queue.
    const waiting = this.runtimeQueuedPrompts.map((entry) =>
      entry.turnId && this.composerStore.deliveryStore.isTakingBack(entry.turnId)
        ? { ...entry, pending: true, unsent: "taking-back" as const }
        : entry,
    );
    return [...priority, ...waiting, ...pending];
  }

  /** External session controls share ordinary delivery, including deferred first input. */
  async sendMessage(text: string) {
    this.chatStore.transcriptInteraction.noteSentMessage();
    return this.deliver({
      sessionId: this.sessionId,
      text,
      attachments: [],
      renderUserMessageAsMarkdown: false,
      delivery: "prompt",
    });
  }

  private async deliver(input: ComposerDeliveryInput) {
    if (this.configurationStore.needsModelSelection)
      throw new Error(this.configurationStore.modelProblem ?? "Choose a model before sending.");
    if (this.configurationStore.integrationStatus)
      throw new Error(this.configurationStore.pickerError ?? "Checking the session integration.");
    if (input.delivery === "steer" && !this.configurationStore.supportsSteering)
      throw new Error("This integration does not support steering.");
    if (input.delivery === "follow-up" && !this.configurationStore.supportsQueue)
      throw new Error("This integration does not support queued messages.");
    if (input.attachments.length && !this.configurationStore.supportsAttachments)
      throw new Error("This integration does not support attachments.");
    if (
      !this.configurationStore.supportsImageAttachments &&
      input.attachments.some((attachment) => attachment.kind === "image")
    )
      throw new Error(imageInputUnsupportedMessage);
    const attachments = outgoingAttachments(input.attachments);
    const start = () => this.props.startSession!({ ...input, attachments });
    if (this.startsOnSend) return start();
    if (!this.outboxTakesIt) {
      const active = await this.prepareForCommand({ orUnstarted: true });
      if (!active) return false;
      if (this.startsOnSend) return start();
    }
    const { operation, input: message } = sessionMessage(
      { ...input, attachments },
      this.admissionDelivery(input),
    );
    const turnId = await this.client.sessionChats[operation](message, {
      signal: input.signal ? AbortSignal.any([this.signal, input.signal]) : this.signal,
    });
    return { turnId };
  }

  /**
   * Input sent while an integration is busy joins its native queue as a follow-up, decided at
   * admission time. Pi queues busy prompts itself, and a send past a paused queue stays a prompt so
   * the queue doesn't hold it.
   */
  private admissionDelivery(input: ComposerDeliveryInput) {
    if (input.delivery !== "prompt") return input.delivery;
    if (input.skipPausedQueue && this.model.queuePaused) return "prompt";
    const { integration, supportsQueue } = this.configurationStore;
    const busy = this.streaming || this.model.activeTurnIds.length > 0;
    return integration !== "pi" && supportsQueue && busy ? "follow-up" : "prompt";
  }

  /** A configuration change that may end the failure this session reports. */
  private repair: Promise<unknown> | undefined;

  private async configureActiveSession<Value>(command: () => Promise<Value>) {
    // Configuration can repair an unavailable saved model without a live projection.
    let repairing = false;
    const active = await this.prepareForCommand().catch((error: unknown) => {
      if (!this.model.lifecycleError && !this.model.observationError) throw error;
      repairing = true;
      return true;
    });
    if (!active) return undefined;
    if (!repairing) return await command();
    const repair = command().then((answer) => {
      // The session runs now. Drop the old failure so a send waits for the reconnect instead of
      // failing with it.
      batch(() => {
        this.model.lifecycleError = undefined;
        this.model.observationError = undefined;
      });
      return answer;
    });
    this.repair = repair;
    try {
      return await repair;
    } finally {
      if (this.repair === repair) this.repair = undefined;
    }
  }

  private async withActiveSession<Value>(command: () => Promise<Value>) {
    if (!(await this.prepareForCommand())) throw new Error("That conversation is unavailable");
    return await command();
  }

  /** Restores the session if needed; commands do not acquire a transcript reader. */
  async prepareForCommand(options?: { orUnstarted: boolean }) {
    if (!(await this.props.ensureSessionActive())) return false;
    // Its outcome, not the failure from before it, decides whether the command can run.
    await this.repair?.catch(() => undefined);
    return this.waitForRuntime(options?.orUnstarted);
  }

  /**
   * The outbox keeps a message across a reload and the server opens its chat, so the message must
   * not wait on this page for the chat to load. Only a session that may never have been started
   * still has to load first, because its first message starts it, and one whose runtime this page
   * has to create.
   */
  private get outboxTakesIt() {
    const creating = !this.model.readyForCommands && this.props.createsRuntime?.();
    return Boolean(
      this.client.outbox &&
      ((this.model.lifecycleObserved && !creating) ||
        isPermanentChatId(this.sessionId) ||
        HostConnectionContext.consume(this)?.connected === false),
    );
  }

  /** Its first message starts this session, so no runtime exists before that. */
  private get startsOnSend() {
    return Boolean(this.props.configuration.deferredNewSession?.() && this.props.startSession);
  }

  /** `orUnstarted` also ends the wait when Cake learns that the session was never started. */
  private waitForRuntime(orUnstarted = false): Promise<boolean> {
    if (this.model.readyForCommands) return Promise.resolve(true);
    if (this.signal.aborted) return Promise.resolve(false);
    const error = this.model.lifecycleError ?? this.model.observationError;
    if (error) return Promise.reject(new Error(error));
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (ready: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        this.signal.removeEventListener("abort", abort);
        dispose();
        if (error) reject(new Error(error));
        else resolve(ready);
      };
      const abort = () => finish(false);
      this.signal.addEventListener("abort", abort, { once: true });
      const dispose = reactiveEffect(() => {
        const error = this.model.lifecycleError ?? this.model.observationError;
        if (error) queueMicrotask(() => finish(false, error));
        else if (this.model.readyForCommands || (orUnstarted && this.startsOnSend))
          queueMicrotask(() => finish(true));
      });
    });
  }

  private async abort(confirmSharedRun?: string) {
    // Stop is offered while a send is still being admitted (ChatStore.canStop). Before the
    // backend admits it there is no turn to stop, so remember the request for that send.
    if (
      !this.streaming &&
      this.model.activeTurnIds.length === 0 &&
      (!this.waitsForBackground || this.composerStore.deliveryStore.activeOperations.length > 0)
    ) {
      if (this.composerStore.deliveryStore.activeOperations.length > 0)
        this.stopBeforeAdmission = true;
      return;
    }
    await this.requestStop(confirmSharedRun);
  }

  private async setQueuePaused(paused: boolean) {
    try {
      await this.client.sessionChats.setQueuePaused(
        { sessionId: this.sessionId, paused },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) this.composerStore.reportError(error, "Queue control");
    }
  }

  private async stopAfterStep(stop: boolean, confirmSharedRun?: string) {
    try {
      await this.client.sessionChats.stopAfterStep(
        {
          sessionId: this.sessionId,
          stop,
          ...(confirmSharedRun === undefined ? null : { confirmSharedRun }),
        },
        { signal: this.signal },
      );
    } catch (error) {
      if (error instanceof Error && sharedRunOf(error)) throw error;
      // The run can end by itself while this is on its way, and then there is nothing to report.
      if (!this.signal.aborted && this.streaming) this.composerStore.reportError(error);
    }
  }

  private async requestStop(confirmSharedRun?: string) {
    try {
      await this.client.sessionChats.abort(
        {
          sessionId: this.sessionId,
          stop: { by: "user" },
          ...(confirmSharedRun === undefined ? null : { confirmSharedRun }),
        },
        { signal: this.signal },
      );
    } catch (error) {
      if (error instanceof Error && sharedRunOf(error)) throw error;
      if (!this.signal.aborted) this.composerStore.reportError(error);
    }
  }

  /** Queue rows have their own display namespace; public queue operations use turn IDs. */
  private queueTarget(partId: string) {
    // Pi knows a queued message by its row, and a permanent chat's own queue by its input.
    if (this.configurationStore.integration === "pi" && !this.configurationStore.permanentChat)
      return partId;
    return this.runtimeQueuedPrompts.find((row) => row.id === partId)?.turnId ?? partId;
  }

  private async stopAndSendQueuedPrompt(partId: string, confirmSharedRun?: string) {
    try {
      await this.client.sessionChats.sendQueuedMessageNow(
        {
          sessionId: this.sessionId,
          partId: this.queueTarget(partId),
          ...(confirmSharedRun === undefined ? null : { confirmSharedRun }),
        },
        { signal: this.signal },
      );
    } catch (error) {
      if (error instanceof Error && sharedRunOf(error)) throw error;
      if (!this.signal.aborted) this.composerStore.reportError(error, "Queued prompt");
    }
  }

  private async reorderQueuedPrompt(id: string, position: number) {
    const entry = this.runtimeQueuedPrompts.find((item) => item.id === id);
    if (!entry?.itemId) return;
    try {
      await this.client.sessionChats.reorderQueuedMessage(
        { sessionId: this.sessionId, itemId: entry.itemId, position },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) this.composerStore.reportError(error, "Queued prompt");
    }
  }

  private async editQueuedPrompt(id: string, text: string) {
    const part = this.model.parts.find((item) => item.partKey === id);
    if (
      !part?.queuedInput ||
      part.queuedInput.command ||
      part.queuedInput.internal ||
      part.crossSession ||
      part.scheduled ||
      part.subagentReport
    )
      return false;
    try {
      await this.client.sessionChats.updateQueuedMessage(
        { sessionId: this.sessionId, partId: this.queueTarget(id), text },
        { signal: this.signal },
      );
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.composerStore.reportError(error, "Queued prompt");
      return false;
    }
  }

  private async editRuntimeQueuedPrompt(partId: string, operation: "remove" | "steer") {
    const command =
      operation === "remove"
        ? this.client.sessionChats.removeQueuedMessage
        : this.client.sessionChats.steerQueuedMessage;
    try {
      await command(
        { sessionId: this.sessionId, partId: this.queueTarget(partId) },
        { signal: this.signal },
      );
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.composerStore.reportError(error, "Queued prompt");
      return false;
    }
  }
}
