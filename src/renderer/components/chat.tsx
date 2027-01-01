import { WidgetSlotLayout } from "./widget-slot-layout";
import type { ComposerInputElement } from "../lib/composer-input-element";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { observer, useOptionalStore } from "r-state-tree/react";
import { flushSync } from "react-dom";
import { cn } from "@/lib/utils";
import { AnnotationSummary } from "@/components/annotation-summary";
import { SubjectHistory } from "./chat-subjects";
import { ContextInspector } from "./context-inspector";
import { ContextUsageButton } from "./ui/context-usage-button";
import { ChatComposer } from "@/components/chat-composer";
import { ChatComposerInput, type ComposerMenuHandle } from "@/components/chat-composer-input";
import type { ComposerFocusHandle, ComposerSubmitOrigin } from "./slash-command-combobox";
import { useComposerEnterContinuation } from "../hooks/use-composer-enter-continuation";
import { ChatHeader } from "./chat-header";
import { ChatLoading } from "./chat-loading";
import { ConversationErrorBoundary } from "./conversation-error-boundary";
import { ConversationViewError } from "./conversation-view-error";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { ChatSubmitAction, StopAfterStepNotice } from "@/components/chat-submit-action";
import { ImagePreview } from "@/components/image-preview";
import {
  ChatTranscript,
  type ChatTranscriptBehavior,
  type TranscriptBottomNavigation,
} from "@/components/chat-transcript";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { PhoneActionsButton } from "@/components/ui/phone-actions-button";
import { ArrowDownIcon, ContextRingIcon } from "@/components/ui/icons";
import { VoiceElsewhereNotice } from "./voice-elsewhere-notice";
import {
  ChatConversationControls,
  VoiceStopNotice,
  VoiceWaitingNotice,
} from "./chat-conversation-controls";
import { RecordingBar, RecordingButton, RecordingNotice } from "./recorded-dictation";
import { QueuedPrompts } from "@/components/queued-prompts";
import { ActivityButton, ComposerActivity } from "./conversation-activity";
import { EphemeralInstructionsButton } from "./ephemeral-instructions";
import { SubmitProblemNotice } from "./submit-problem-notice";
import { ScheduleMessageDialog } from "@/components/schedule-message-dialog";
import { ModelSwitchDialog } from "@/components/model-switch-dialog";
import { SharedRunDialog } from "@/components/shared-run-dialog";
import { SourceAttachment } from "@/components/source-attachment";
import { AttachmentTile } from "@/components/ui/attachment-tile";
import { TextAttachment } from "./ui/text-attachment";
import { WidgetItemAttachment } from "./widget-item-attachment";
import { ContentTransition } from "@/components/ui/content-transition";
import { TooltipBubble, useTooltip } from "@/components/ui/tooltip";
import { messageSelectionKeyAction, recentStepKeyAction } from "../lib/message-selection-keys";
import { chatRecordingTarget } from "../dictation/recording-target";
import { useIntegrationIdentity } from "../lib/use-integration-identity";
import { RootStore } from "../stores/RootStore";
import type { ChatStore } from "../stores/ChatStore";

function formatCompactTokenCount(tokens: number | null | undefined) {
  if (tokens === null || tokens === undefined) return "Unknown";
  if (tokens < 1_000) return tokens.toLocaleString();

  const [divisor, suffix] = tokens >= 1_000_000 ? [1_000_000, "m"] : [1_000, "k"];
  const value = tokens / divisor;
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(decimals))}${suffix}`;
}

// Observer-wrapped: reads ChatStore.usage (an observable props getter), so live
// usage events re-render the gauge even while Chat itself is otherwise idle.
const Usage = observer(function Usage({ store }: { store: ChatStore }) {
  const usage = store.usage;
  const cache = store.promptCache.prediction;
  const { anchor, hide, show } = useTooltip();
  if (store.estimatedContextUsage) {
    return (
      <ContextUsageButton
        total={usage?.context?.tokens ?? undefined}
        limit={usage?.context?.contextWindow}
        cacheState={cache?.state ?? "unknown"}
        detail={
          usage?.context?.tokens == null
            ? "Context usage is unavailable from the side-chat runtime."
            : "Estimated active model context, including inherited context when present. Not cumulative billed tokens."
        }
      />
    );
  }
  if (!usage) return null;
  const context = usage.context;
  const percent =
    context?.percent === null || context?.percent === undefined
      ? undefined
      : Math.round(context.percent);
  const contextLabel =
    percent === undefined ? "Context usage unavailable" : `${percent}% context used`;
  const contextTitle = context
    ? `${context.tokens === null ? "Unknown" : context.tokens.toLocaleString()} of ${context.contextWindow.toLocaleString()} context tokens`
    : "Context usage is unavailable";
  const contextTokenSummary = context
    ? `${formatCompactTokenCount(context.tokens)} / ${formatCompactTokenCount(context.contextWindow)} tokens`
    : "Context usage unavailable";
  const contextState =
    percent === undefined
      ? "unknown"
      : percent >= 90
        ? "critical"
        : percent >= 70
          ? "high"
          : percent >= 40
            ? "moderate"
            : "normal";
  const cacheSummary = cache ? `${cache.label}. ${cache.detail}` : "Cache status unavailable";
  const tooltipLabel = `${contextTitle}. ${usage.tokens.total.toLocaleString()} billed tokens. ${cacheSummary}`;
  return (
    <div
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center gap-1.5 rounded-[7px] p-0 text-xs text-muted-foreground tabular-nums select-none hover:bg-foreground/[0.06] hover:text-foreground transition-colors cursor-default @min-[28rem]/context-composer:w-auto @min-[28rem]/context-composer:px-2",
        cache?.state === "likely-warm" &&
          "shadow-[inset_0_-1px_color-mix(in_srgb,var(--success)_40%,transparent)]",
        cache?.state === "uncertain" &&
          "shadow-[inset_0_-1px_color-mix(in_srgb,var(--warning)_40%,transparent)]",
      )}
      aria-label={`${contextLabel}; ${contextTokenSummary}; ${cacheSummary}`}
      aria-description={tooltipLabel}
      data-context-state={contextState}
      data-cache-state={cache?.state ?? "unknown"}
      tabIndex={0}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseOver={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onMouseDown={hide}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
      }}
      onBlur={hide}
    >
      <ContextRingIcon
        percent={percent ?? 0}
        strokeClassName={
          contextState === "critical"
            ? "stroke-destructive"
            : contextState === "high"
              ? "stroke-warning"
              : contextState === "moderate"
                ? "stroke-attention"
                : "stroke-accent"
        }
      />
      <span className="hidden font-semibold text-foreground @min-[28rem]/context-composer:inline">
        {percent === undefined ? "—" : `${percent}%`}
      </span>
      {context && (
        <span className="hidden whitespace-nowrap text-muted-foreground @min-[40rem]/context-composer:inline">
          {`${formatCompactTokenCount(context.tokens)}/${formatCompactTokenCount(context.contextWindow)}`}
        </span>
      )}
      {anchor && <TooltipBubble label={tooltipLabel} anchor={anchor} placement="above" wrap />}
    </div>
  );
});

const HandoffNotice = observer(function HandoffNotice({
  root,
  currentSessionId,
  currentIntegration,
}: {
  root: RootStore;
  currentSessionId: string;
  currentIntegration: string;
}) {
  const identity = useIntegrationIdentity(root.sidebarStore.integrations, currentIntegration);
  return (
    <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-xl border border-hairline bg-background px-4 py-3 text-sm text-muted-foreground">
      <span>
        This session was handed off to{" "}
        {identity?.name ?? (currentIntegration === "pi" ? "Pi" : currentIntegration)}.
      </span>
      <button
        type="button"
        className="text-accent hover:underline"
        onClick={() => void root.navigationStore.openSession(currentSessionId)}
      >
        Open current session →
      </button>
    </div>
  );
});

// Local to the composer: not a delivered message or an admitted queue entry.
const DictationSubmission = observer(function DictationSubmission({ store }: { store: ChatStore }) {
  const status = store.dictationSubmissionStatus;
  if (!status) return null;
  if (status === "failed")
    return (
      <div
        role="alert"
        className="mb-2 rounded-md bg-background px-3 py-2 text-sm text-destructive"
      >
        Not sent. Dictation didn’t finish. Review the draft or retry dictation.
      </div>
    );
  return (
    <div
      role="status"
      data-slot="pending-dictation"
      className="mb-2 ml-auto flex w-fit max-w-full items-center gap-3 rounded-xl border border-hairline bg-user-message px-3 py-2 text-user-message-foreground"
    >
      {store.draft.trim() && <span className="truncate text-sm">{store.draft}</span>}
      <span className="shrink-0 text-xs text-muted-foreground">Sends when dictation finishes…</span>
    </div>
  );
});

const focusIsFree = () =>
  document.activeElement === null || document.activeElement === document.body;

export function Chat(props: ComponentProps<typeof ChatView>) {
  const { store } = props;
  return (
    <ConversationErrorBoundary
      sessionId={store.id}
      version={store.id}
      fallback={(error, retry) => (
        <ConversationViewError
          title="This chat could not be shown"
          error={error}
          sessionId={store.id}
          onRetry={retry}
        />
      )}
    >
      <ChatView {...props} />
    </ConversationErrorBoundary>
  );
}

const ChatView = observer(function ChatView({
  store,
  header,
  transcriptBehavior,
  empty,
  footer,
  error,
  composerContent,
  composerHeader,
  widgets,
  composerLeadingAccessory,
  className = "",
  embedded = false,
  compact = false,
  composerFocusEnabled = true,
  parkComposerFocusWhileDictating = true,
  showContextUsage = true,
  transcriptTransition,
  messagesLoading = store.messagesLoading,
}: {
  store: ChatStore;
  /** Names a main chat on its section-heading row. Other chats are named by their panel. */
  header?: ReactNode;
  transcriptBehavior?: ChatTranscriptBehavior;
  empty?: ReactNode;
  footer?: ReactNode;
  error?: { message: string; details?: string; title?: string };
  composerContent?: ReactNode;
  composerHeader?: ReactNode;
  widgets?: Partial<Record<"top" | "bottom" | "left" | "right", ReactNode>>;
  composerLeadingAccessory?: { content: ReactNode; visible: boolean };
  className?: string;
  embedded?: boolean;
  /** Visual density only; all Chat surfaces retain the shared virtualized transcript. */
  compact?: boolean;
  composerFocusEnabled?: boolean;
  /** Drop-down entry is an explicit writing action, even with dictation enabled. */
  parkComposerFocusWhileDictating?: boolean;
  showContextUsage?: boolean;
  transcriptTransition?: { contentKey?: string; requestedKey?: string; ready: boolean };
  /** Shows nothing but that the messages are loading. */
  messagesLoading?: boolean;
}) {
  const root = useOptionalStore(RootStore);
  const project = root?.sessionRegistry.peekSession(store.id);
  const subject = project?.subject;
  const history = subject && project?.subjectHistory;
  const layoutRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<ComposerInputElement>(null);
  const composerFocusRef = useRef<ComposerFocusHandle>(null);
  const composerMenuRef = useRef<ComposerMenuHandle>(null);
  const [bottomNavigation, setBottomNavigation] = useState<TranscriptBottomNavigation>();
  const handoff = root?.sessionCatalogStore.handoffTarget(store.id);
  // The list draws arrived messages only once it has placed them. Until then the indicator stays,
  // and the composer is measured but not drawn, so both appear together and nothing moves.
  const placing = store.transcriptInteraction.placingMessages;
  const [waited, setWaited] = useState(messagesLoading);
  useLayoutEffect(() => {
    if (messagesLoading) setWaited(true);
    // The list may have started in this commit, after this render read it.
    else if (!store.transcriptInteraction.placingMessages) setWaited(false);
  }, [messagesLoading, placing, store]);
  const settling = waited && !messagesLoading;
  // Keys such as those that step through Recents need focus in the pane, and the composer that
  // usually has it is not there yet. It takes the focus over, unless the user has moved it.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const opens = !opened.current;
    opened.current = true;
    if (!messagesLoading || !composerFocusEnabled) return;
    if (opens ? root?.navigationStore.focusMovedWhileOpening(store.id) : !focusIsFree()) return;
    layoutRef.current?.focus({ preventScroll: true });
  }, [messagesLoading, composerFocusEnabled, root, store]);
  const focusMovedWhileLoading = () =>
    waited && !focusIsFree() && document.activeElement !== layoutRef.current;
  const composerVisible = store.composerVisible && !handoff && !messagesLoading;
  const dockVisible = composerVisible || (Boolean(handoff) && !messagesLoading);
  useLayoutEffect(
    () => (composerVisible ? store.retainComposer() : undefined),
    [composerVisible, store],
  );
  // The to-do selection bar names the conversation while it is focused on one to-do or topic.
  const showHeader =
    Boolean(header) && !(isCakeChatSessionId(store.id) && transcriptBehavior?.todos?.openSubject);
  const composerConfiguration = store.composerConfiguration;
  const recordedDictation = root?.recordedDictationStore;
  useComposerEnterContinuation(
    store,
    composerVisible && composerFocusEnabled,
    composerInputRef,
    composerFocusRef,
  );
  // An in-flight Enter belongs to this mounted conversation, not a later visit.
  const composerLifetime = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    composerLifetime.current = lifetime;
    return () => lifetime.abort();
  }, [store, store.id]);
  const submitMessage = async (value?: string, origin?: ComposerSubmitOrigin | "voice") => {
    if (store.dictationSubmissionStatus === "pending") return;
    const canSend = store.canSubmitDraft(value ?? store.draft) && !store.editingMessage;
    const focusAtSubmit = document.activeElement;
    const parkFocus = composerFocusRef.current?.shouldParkFocus();
    const plainEnter = origin === "composer-enter";
    const continuation =
      !store.queuePaused && canSend && (plainEnter || parkFocus)
        ? store.beginEnterContinuation()
        : undefined;
    await store.submit(value, {
      enterContinuation: continuation,
      composer: plainEnter ? "enter" : origin === "voice" ? "voice" : "other",
      composerEnter: origin && origin !== "voice" ? composerLifetime.current?.signal : undefined,
    });
    if (
      parkFocus &&
      continuation !== undefined &&
      store.hasEnterContinuation &&
      document.activeElement === focusAtSubmit
    )
      composerFocusRef.current?.requestFocus();
  };
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    const dock = composerDockRef.current;
    if (!layout) return;
    if (embedded || !dock) {
      layout.style.setProperty(
        "--composer-dock-height",
        embedded ? "0px" : "var(--safe-bottom, 0px)",
      );
      return;
    }

    const updateInset = () => {
      // The stack starts at its first docked surface (a notice above the composer, or the
      // composer itself), not at the dock's transparent gradient padding.
      const stackTop = dock
        .querySelector<HTMLElement>('[data-slot="composer-stack"]')
        ?.getBoundingClientRect().top;
      const inset =
        stackTop === undefined
          ? dock.offsetHeight
          : layout.getBoundingClientRect().bottom - stackTop;
      layout.style.setProperty("--composer-dock-height", `${inset}px`);
    };
    updateInset();
    const resizeObserver =
      "ResizeObserver" in globalThis ? new globalThis.ResizeObserver(updateInset) : undefined;
    resizeObserver?.observe(dock);
    return () => resizeObserver?.disconnect();
  }, [dockVisible, embedded]);
  // Stepping through Recents leaves focus beside a written draft so arrows keep navigating.
  // Typing there continues the draft, as if its input had been focused.
  const continueParkedDraft = (event: KeyboardEvent<HTMLDivElement>) => {
    const input = composerInputRef.current;
    const focus = composerFocusRef.current;
    if (!input || event.target !== focus?.parkingAnchor() || focus.shouldParkFocus()) return;
    if (event.key.length !== 1 || event.altKey || event.ctrlKey || event.metaKey) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const promoteConversation = () => root?.appShellStore.promoteActiveConversation();
  // Capture phase: an existing message selection takes Escape before the composer's
  // stop action. The rules in message-selection-keys keep text editing untouched.
  const handleMessageSelectionKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const pane = layoutRef.current;
    if (!pane) return;
    const composerInput = composerInputRef.current;
    const step = recentStepKeyAction(event.nativeEvent, { pane, composerInput });
    if (step && root?.recentNavigationStore.step(step)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    continueParkedDraft(event);
    const interaction = store.transcriptInteraction;
    const action = messageSelectionKeyAction(event.nativeEvent, {
      pane,
      composerInput,
      hasSelection: interaction.selectedMessageId !== undefined,
    });
    if (!action) return;
    const handled =
      action === "select-previous"
        ? interaction.selectPreviousMessage()
        : action === "select-next"
          ? interaction.selectNextMessage()
          : (interaction.clearMessageSelection(), true);
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "select-next" && interaction.selectedMessageId === undefined) {
      // Arrowing past the newest message returns to the newest content and to writing.
      interaction.returnToBottom();
      if (document.activeElement !== composerInputRef.current)
        composerFocusRef.current?.requestFocus();
    }
  };
  const composerAnnotations = composerVisible ? store.annotations : [];
  const composerAttachments = composerVisible ? store.attachments : [];
  const composer = dockVisible && (
    <div
      ref={composerDockRef}
      data-slot="composer-dock"
      className={cn(
        "@container/composer-dock",
        settling && "opacity-0",
        embedded
          ? "min-w-0"
          : "absolute inset-x-0 bottom-0 z-10 w-full max-w-full min-w-0 pointer-events-none bg-gradient-to-b from-transparent to-background/28 px-6 pb-4 pt-5 max-[620px]:px-2.5 phone:px-2 phone:pb-[max(0.5rem,var(--safe-bar))]",
      )}
    >
      <div
        data-slot="composer-stack"
        className={cn(
          "relative mx-auto w-full min-w-0",
          // Pane composers keep a stable gutter for Scroll to bottom on the right and a matching
          // one on the left, so the composer itself stays centered under the transcript.
          // Embedded popover composers are narrow and reserve the right gutter only while shown.
          // Phones give the composer that width; the button floats above it instead.
          embedded ? bottomNavigation?.conversationId === store.id && "pr-12" : "px-12 phone:px-0",
          embedded ? "max-w-[54.25rem]" : "max-w-[57.25rem]",
        )}
      >
        {handoff && root && <HandoffNotice root={root} {...handoff} />}
        {composerVisible && <DictationSubmission store={store} />}
        {composerVisible && (
          <ChatComposer
            className={embedded ? "chat-embedded-workbench-composer" : undefined}
            configuration={composerConfiguration}
            header={composerHeader}
            onSubmit={(event) => {
              event.preventDefault();
              void submitMessage();
            }}
            input={
              <ChatComposerInput
                key={store.id}
                store={store}
                inputRef={composerInputRef}
                focusRef={composerFocusRef}
                menuRef={composerMenuRef}
                focusEnabled={composerFocusEnabled}
                leaveFocus={focusMovedWhileLoading}
                parkFocusWhileDictating={parkComposerFocusWhileDictating}
                onSubmit={submitMessage}
              />
            }
            toolbarSeparated={false}
            toolbarOverride={
              recordedDictation?.targetId === store.id && (
                <RecordingBar dictation={recordedDictation} />
              )
            }
            leadingAccessory={composerLeadingAccessory?.content}
            leadingAccessoryVisible={composerLeadingAccessory?.visible}
            toolbarLeading={
              <>
                {store.conversationMode && (
                  <ChatConversationControls
                    conversation={store.conversationMode.workflow}
                    target={store.conversationMode.target}
                  />
                )}
                {store.conversationMode?.workflow.enabled && composerConfiguration && (
                  <div className="mx-0.5 h-4 w-px bg-border/60" aria-hidden="true" />
                )}
              </>
            }
            toolbarActions={
              <>
                <EphemeralInstructionsButton store={store.ephemeralInstructions} />
                <ComposerActivity chat={store} />
                {showContextUsage &&
                  (store.contextInspector ? (
                    <ContextInspector store={store.contextInspector} usage />
                  ) : (
                    <Usage store={store} />
                  ))}
                {composerVisible &&
                  (store.composerConfiguration ||
                    store.sessionReferencePicker ||
                    store.canMoveDraft) && (
                    <PhoneActionsButton
                      label="Message options"
                      onOpen={(x, y) => composerMenuRef.current?.(x, y)}
                    />
                  )}
                {recordedDictation && (
                  <RecordingButton
                    dictation={recordedDictation}
                    targetId={store.id}
                    target={() => chatRecordingTarget(store)}
                    onOpenRecording={(id) =>
                      void root?.navigationStore.openSessionLink(id).catch((error: unknown) =>
                        root.toastStore.show({
                          tone: "error",
                          title: "Could not open the chat",
                          message: error instanceof Error ? error.message : String(error),
                        }),
                      )
                    }
                  />
                )}
                <ChatSubmitAction store={store} />
              </>
            }
          >
            <QueuedPrompts store={store} />
            {root && (
              <VoiceElsewhereNotice presence={root.voicePresenceStore} sessionId={store.id} />
            )}
            {store.conversationMode && (
              <>
                <VoiceStopNotice
                  conversation={store.conversationMode.workflow}
                  target={store.conversationMode.target}
                />
                <VoiceWaitingNotice
                  conversation={store.conversationMode.workflow}
                  target={store.conversationMode.target}
                />
              </>
            )}
            <StopAfterStepNotice store={store} />
            {store.sendStalled && (
              <div
                className="flex items-center gap-2 px-2 pb-2 text-xs text-muted-foreground"
                role="status"
              >
                Still sending…
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 font-normal"
                  onClick={() => store.cancelStalledSend()}
                >
                  Cancel
                </Button>
              </div>
            )}
            <SubmitProblemNotice store={store} />
            {recordedDictation && (
              <RecordingNotice dictation={recordedDictation} targetId={store.id} />
            )}
            {composerContent}
            {(composerAnnotations.length > 0 ||
              composerAttachments.some((attachment) => attachment.kind !== "annotation")) && (
              <div
                className={cn(
                  "flex flex-wrap items-start gap-2",
                  composerAnnotations.length > 0 ? "px-2 pt-2" : "px-1.5 pb-1.5 pt-0.5",
                  composerAnnotations.length > 0 &&
                    composerLeadingAccessory?.content &&
                    "pl-12 @4xl/composer-dock:pl-2",
                )}
              >
                <AnnotationSummary
                  annotations={composerAnnotations}
                  onRemove={(id) => store.removeAnnotation(id)}
                />
                {composerAttachments.map((attachment, index) =>
                  attachment.kind === "annotation" ? null : attachment.kind === "source" ? (
                    <SourceAttachment
                      key={`${attachment.kind}-${attachment.name}-${index}`}
                      attachment={attachment}
                      presentation="attachment"
                      onOpen={transcriptBehavior?.openSourceLocation}
                      onRemove={() => store.removeAttachment(index)}
                    />
                  ) : attachment.kind === "text" ? (
                    <TextAttachment
                      key={`text-${index}`}
                      name={attachment.name}
                      text={attachment.text}
                      onRemove={() => store.removeAttachment(index)}
                    />
                  ) : attachment.kind === "widget-item" ? (
                    <WidgetItemAttachment
                      key={`widget-item-${attachment.widget.lineageId}-${attachment.itemId}`}
                      item={attachment}
                      onRemove={() => store.removeAttachment(index)}
                    />
                  ) : attachment.kind === "image" ? (
                    <ImagePreview
                      key={`${attachment.kind}-${attachment.name}-${index}`}
                      src={`data:${attachment.mimeType};base64,${attachment.data}`}
                      alt={attachment.name}
                      presentation="attachment"
                      onRemove={() => store.removeAttachment(index)}
                    />
                  ) : (
                    <AttachmentTile
                      key={`${attachment.kind}-${attachment.name}-${index}`}
                      name={attachment.name}
                      onRemove={() => store.removeAttachment(index)}
                    />
                  ),
                )}
              </div>
            )}
          </ChatComposer>
        )}
        {bottomNavigation?.conversationId === store.id && (
          <IconButton
            tooltip="Scroll to bottom"
            hotkey="scroll-to-bottom"
            data-chat-scroll-to-bottom
            className={cn(
              "pointer-events-auto absolute right-0 bottom-2 size-9 rounded-full hover:bg-muted/85 focus-visible:ring-3 focus-visible:ring-ring/25 motion-reduce:transition-none",
              !embedded &&
                "phone:right-1 phone:bottom-full phone:mb-2 phone:border phone:border-hairline phone:bg-popover phone:text-foreground phone:shadow-md phone:hover:bg-muted",
            )}
            onClick={() => bottomNavigation.jumpToBottom()}
          >
            <ArrowDownIcon />
          </IconButton>
        )}
      </div>
    </div>
  );
  const messageBehavior =
    transcriptBehavior?.canReplyToMessage && composerVisible
      ? {
          ...transcriptBehavior,
          onReplyToMessage: (entryId: string) => {
            flushSync(() => store.replyToMessage(entryId));
            requestAnimationFrame(() => {
              const input = composerInputRef.current;
              if (!input) return;
              // Reply is an explicit writing action, like clicking the input itself.
              input.focus();
              input.setSelectionRange(input.value.length, input.value.length);
              input.scrollTop = input.scrollHeight;
            });
          },
        }
      : transcriptBehavior;
  return (
    <WidgetSlotLayout enabled={Boolean(widgets)}>
      {widgets?.top}
      <div className="flex min-h-0 min-w-0 flex-1">
        {widgets?.left}
        <div
          ref={layoutRef}
          data-slot="chat"
          data-avatar-bounds
          tabIndex={messagesLoading || settling ? -1 : undefined}
          data-composer-focus-enabled={composerVisible && composerFocusEnabled}
          onKeyDownCapture={handleMessageSelectionKey}
          // Promoting re-renders the composer, so let the field take the typed text first.
          onInput={() => queueMicrotask(promoteConversation)}
          onPaste={promoteConversation}
          onPointerDownCapture={promoteConversation}
          className={cn(
            "relative grid h-full w-full max-w-full min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)_auto] overflow-hidden outline-none",
            compact && "chat-layout-compact",
            className,
          )}
        >
          {showHeader && <ChatHeader>{header}</ChatHeader>}
          <ContentTransition
            contentKey={transcriptTransition?.contentKey ?? store.id}
            requestedKey={transcriptTransition?.requestedKey}
            ready={transcriptTransition?.ready}
            enabled={Boolean(transcriptTransition)}
            // Mounted, because the transcript is what asks for the messages.
            className={cn(messagesLoading && !transcriptTransition?.requestedKey && "invisible")}
          >
            <ConversationErrorBoundary
              sessionId={store.id}
              version={store.id}
              fallback={(error, retry) => (
                <ConversationViewError
                  title="The messages could not be shown"
                  error={error}
                  sessionId={store.id}
                  onRetry={retry}
                />
              )}
            >
              <ChatTranscript
                store={store}
                belowHeader={showHeader}
                onBottomNavigationChange={setBottomNavigation}
                behavior={messageBehavior}
                subjectHistory={
                  history && subject
                    ? (scroller) => (
                        <SubjectHistory
                          store={history}
                          subjectId={subject.subjectId}
                          exclude={store.id}
                          scroller={scroller}
                        />
                      )
                    : undefined
                }
                empty={empty}
                footer={footer}
                error={error}
                key={store.id}
              />
            </ConversationErrorBoundary>
          </ContentTransition>
          {(messagesLoading || settling) && (
            <ChatLoading
              settling={settling}
              onRetry={store.canRetryOpening ? () => store.retryOpening() : undefined}
            />
          )}
          {!composerVisible &&
            !messagesLoading &&
            store.scheduledMessageInteraction.messages.length > 0 && (
              <div className="relative border-t border-border bg-background px-6 py-2 max-[620px]:px-2.5">
                <ActivityButton chat={store} />
              </div>
            )}
          {composer}
        </div>
        {widgets?.right}
      </div>
      {widgets?.bottom}
      <SharedRunDialog store={store.sharedRunPrompt} />
      {store.configuration && <ModelSwitchDialog configuration={store.configuration} />}
      {store.scheduleMessage && <ScheduleMessageDialog store={store.scheduleMessage} />}
    </WidgetSlotLayout>
  );
});
