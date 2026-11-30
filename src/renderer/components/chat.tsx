import { WidgetSlotLayout } from "./widget-slot-layout";
import type { ComposerInputElement } from "../lib/composer-input-element";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { flushSync } from "react-dom";
import { cn } from "@/lib/utils";
import { AnnotationSummary } from "@/components/annotation-summary";
import { ContextInspector } from "./context-inspector";
import { ChatMemoryNotice, ChatMemoryPause } from "./chat-memory-blocker";
import { ContextUsageButton } from "./ui/context-usage-button";
import { ChatComposer } from "@/components/chat-composer";
import { ChatComposerInput } from "@/components/chat-composer-input";
import type { ComposerFocusHandle, ComposerSubmitOrigin } from "./slash-command-combobox";
import { useComposerEnterContinuation } from "../hooks/use-composer-enter-continuation";
import { ChatSubmitAction } from "@/components/chat-submit-action";
import { ImagePreview } from "@/components/image-preview";
import {
  ChatTranscript,
  type ChatTranscriptBehavior,
  type TranscriptBottomNavigation,
} from "@/components/chat-transcript";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ArrowDownIcon } from "@/components/ui/icons";
import { ChatConversationControls } from "./chat-conversation-controls";
import { QueuedPrompts } from "@/components/queued-prompts";
import { ScheduledPrompts } from "@/components/scheduled-prompts";
import { RewordPromptDialog } from "@/components/reword-prompt-dialog";
import { SourceAttachment } from "@/components/source-attachment";
import { AttachmentTile } from "@/components/ui/attachment-tile";
import { TextAttachment } from "./ui/text-attachment";
import { WidgetItemAttachment } from "./widget-item-attachment";
import { ContentTransition } from "@/components/ui/content-transition";
import { TooltipBubble, useTooltip } from "@/components/ui/tooltip";
import { messageSelectionKeyAction } from "../lib/message-selection-keys";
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
  const tooltipLabel = `${contextTitle} · ${usage.tokens.total.toLocaleString()} billed tokens · ${cacheSummary}`;
  return (
    <div
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center gap-1.5 rounded-full border bg-muted/40 p-0 font-mono text-xs text-muted-foreground tabular-nums select-none hover:bg-muted/70 hover:text-foreground transition-colors cursor-default @min-[28rem]/context-composer:w-auto @min-[28rem]/context-composer:px-2",
        cache?.state === "likely-warm"
          ? "border-success/50"
          : cache?.state === "uncertain"
            ? "border-warning/50"
            : "border-border/60",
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
      <svg className="size-3.5 shrink-0 overflow-visible" viewBox="0 0 16 16" aria-hidden="true">
        <circle
          className="fill-none stroke-muted-foreground/30 [stroke-width:2]"
          cx="8"
          cy="8"
          r="6"
          pathLength="100"
        />
        <circle
          className={cn(
            "fill-none [stroke-width:2] [stroke-linecap:round] -rotate-90 origin-center",
            contextState === "critical"
              ? "stroke-destructive"
              : contextState === "high"
                ? "stroke-warning"
                : contextState === "moderate"
                  ? "stroke-attention"
                  : "stroke-foreground/80",
          )}
          cx="8"
          cy="8"
          r="6"
          pathLength="100"
          strokeDasharray={`${Math.min(100, percent ?? 0)} 100`}
        />
      </svg>
      <span className="hidden font-semibold text-foreground @min-[28rem]/context-composer:inline">
        {percent === undefined ? "—" : `${percent}%`}
      </span>
      {context && (
        <span className="hidden whitespace-nowrap text-muted-foreground @min-[40rem]/context-composer:inline">
          ·{" "}
          {`${formatCompactTokenCount(context.tokens)}/${formatCompactTokenCount(context.contextWindow)}`}
        </span>
      )}
      {anchor && <TooltipBubble label={tooltipLabel} anchor={anchor} placement="above" wrap />}
    </div>
  );
});

export const Chat = observer(function Chat({
  store,
  transcriptBehavior,
  empty,
  footer,
  error,
  status,
  composerContent,
  composerHeader,
  widgets,
  composerLeadingAccessory,
  pluginActions,
  className = "",
  embedded = false,
  compact = false,
  inlineComposer = false,
  composerFocusEnabled = true,
  parkComposerFocusWhileDictating = true,
  showContextUsage = true,
  transcriptTransition,
}: {
  store: ChatStore;
  transcriptBehavior?: ChatTranscriptBehavior;
  empty?: ReactNode;
  footer?: ReactNode;
  error?: { message: string; details?: string; title?: string };
  status?: ReactNode;
  composerContent?: ReactNode;
  composerHeader?: ReactNode;
  widgets?: Partial<Record<"top" | "bottom" | "left" | "right", ReactNode>>;
  composerLeadingAccessory?: { content: ReactNode; visible: boolean };
  pluginActions?: ReactNode;
  className?: string;
  embedded?: boolean;
  /** Visual density only; all Chat surfaces retain the shared virtualized transcript. */
  compact?: boolean;
  inlineComposer?: boolean;
  composerFocusEnabled?: boolean;
  /** Drop-down entry is an explicit writing action, even with dictation enabled. */
  parkComposerFocusWhileDictating?: boolean;
  showContextUsage?: boolean;
  transcriptTransition?: { contentKey?: string; requestedKey?: string; ready: boolean };
}) {
  const layoutRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<ComposerInputElement>(null);
  const composerFocusRef = useRef<ComposerFocusHandle>(null);
  const [bottomNavigation, setBottomNavigation] = useState<TranscriptBottomNavigation>();
  const [promptedSelection, setPromptedSelection] = useState<{
    draft: string;
    start: number;
    end: number;
    text: string;
  }>();
  const composerVisible = store.composerVisible;
  const composerConfiguration = store.modelPickerVisible ? store.configuration : undefined;
  const activatingDraft = store.isDraftSession && !store.editingMessage;
  useComposerEnterContinuation(
    store,
    composerVisible && !activatingDraft && composerFocusEnabled,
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
  const submitMessage = async (value?: string, origin?: ComposerSubmitOrigin) => {
    const canSend = store.canSubmitValue(value) && !store.editingMessage;
    const focusAtSubmit = document.activeElement;
    const parkFocus = composerFocusRef.current?.shouldParkFocus();
    const plainEnter = origin === "composer-enter";
    const continuation =
      !store.queuePaused && canSend && (plainEnter || parkFocus)
        ? store.beginEnterContinuation()
        : undefined;
    await store.submit(value, {
      enterContinuation: continuation,
      composer: plainEnter ? "enter" : "other",
      composerEnter: origin ? composerLifetime.current?.signal : undefined,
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
      layout.style.setProperty("--composer-dock-height", "0px");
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
  }, [composerVisible, embedded]);
  // Capture phase: an existing message selection takes Escape before the composer's
  // stop action. The rules in message-selection-keys keep text editing untouched.
  const handleMessageSelectionKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const pane = layoutRef.current;
    if (!pane) return;
    const interaction = store.transcriptInteraction;
    const action = messageSelectionKeyAction(event.nativeEvent, {
      pane,
      composerInput: composerInputRef.current,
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
  const restoreSelection = (selection: { start: number; end: number }) => {
    requestAnimationFrame(() => {
      const input = composerInputRef.current;
      if (!input) return;
      composerFocusRef.current?.requestFocus();
      input.setSelectionRange(selection.start, selection.end);
    });
  };
  const reword = async (
    selection: { draft: string; start: number; end: number; text: string },
    prompt?: string,
  ) => {
    const rewritten = await store.rewordComposerSelection(selection.text, prompt);
    if (!rewritten || store.draft !== selection.draft) {
      setPromptedSelection(undefined);
      if (store.draft === selection.draft) restoreSelection(selection);
      return;
    }
    const input = composerInputRef.current;
    if (!input) {
      setPromptedSelection(undefined);
      return;
    }
    const focused = composerFocusRef.current?.requestFocus();
    input.setSelectionRange(selection.start, selection.end);
    // Chromium's editing command needs editable focus. Do not acquire it just for undo
    // while unmuted dictation is enabled; update the draft without restarting capture.
    const recordedUndo = focused && document.execCommand("insertText", false, rewritten);
    if (!recordedUndo)
      store.setDraft(
        `${selection.draft.slice(0, selection.start)}${rewritten}${selection.draft.slice(selection.end)}`,
      );
    setPromptedSelection(undefined);
    restoreSelection({
      start: selection.start + rewritten.length,
      end: selection.start + rewritten.length,
    });
  };
  const composerAnnotations = composerVisible && !activatingDraft ? store.annotations : [];
  const composerAttachments = composerVisible && !activatingDraft ? store.attachments : [];
  const composer = composerVisible && (
    <div
      ref={composerDockRef}
      data-slot="composer-dock"
      className={cn(
        "@container/composer-dock",
        embedded
          ? "min-w-0"
          : "absolute inset-x-0 bottom-0 z-10 w-full max-w-full min-w-0 pointer-events-none bg-gradient-to-b from-transparent to-background/28 px-6 pb-4 pt-5 max-[620px]:px-2.5",
      )}
    >
      <div
        data-slot="composer-stack"
        className={cn(
          "relative mx-auto w-full min-w-0",
          // Pane composers keep a stable gutter for Scroll to bottom on the right and a matching
          // one on the left, so the composer itself stays centered under the transcript.
          // Embedded popover composers are narrow and reserve the right gutter only while shown.
          embedded ? bottomNavigation?.conversationId === store.id && "pr-12" : "px-12",
          embedded ? "max-w-[54.25rem]" : "max-w-[57.25rem]",
        )}
      >
        {store.contextInspector?.memoryPause && <ChatMemoryPause store={store.contextInspector} />}
        {store.contextInspector?.memoryNotice && (
          <ChatMemoryNotice store={store.contextInspector} />
        )}
        <ChatComposer
          className={embedded ? "chat-embedded-workbench-composer" : undefined}
          configuration={composerConfiguration}
          inline={inlineComposer}
          header={composerHeader}
          onSubmit={(event) => {
            event.preventDefault();
            if (activatingDraft) void store.activateDraft();
            else void submitMessage();
          }}
          input={
            activatingDraft ? undefined : (
              <ChatComposerInput
                key={store.id}
                store={store}
                inputRef={composerInputRef}
                focusRef={composerFocusRef}
                focusEnabled={composerFocusEnabled}
                parkFocusWhileDictating={parkComposerFocusWhileDictating}
                onReword={(selection) => void reword(selection)}
                onPromptedReword={setPromptedSelection}
                onSubmit={submitMessage}
              />
            )
          }
          toolbarSeparated={!activatingDraft}
          leadingAccessory={composerLeadingAccessory?.content}
          leadingAccessoryVisible={composerLeadingAccessory?.visible}
          toolbarLeading={
            !activatingDraft && (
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
            )
          }
          toolbarActions={
            <>
              {showContextUsage &&
                !activatingDraft &&
                (store.contextInspector ? (
                  <ContextInspector store={store.contextInspector} usage />
                ) : (
                  <Usage store={store} />
                ))}
              {!activatingDraft && pluginActions}
              <ChatSubmitAction store={store} />
            </>
          }
        >
          {!activatingDraft && <QueuedPrompts store={store} />}
          {!activatingDraft && store.rewording && (
            <div className="px-2 pb-2 text-xs text-muted-foreground" role="status">
              Rewording selection…
            </div>
          )}
          {!activatingDraft && store.sendStalled && (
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
          {!activatingDraft && composerContent}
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
        {bottomNavigation?.conversationId === store.id && (
          <IconButton
            tooltip="Scroll to bottom"
            hotkey="scroll-to-bottom"
            data-chat-scroll-to-bottom
            className="pointer-events-auto absolute right-0 bottom-2 size-9 rounded-full hover:bg-muted/85 focus-visible:ring-3 focus-visible:ring-ring/25 motion-reduce:transition-none"
            onClick={() => bottomNavigation.jumpToBottom()}
          >
            <ArrowDownIcon />
          </IconButton>
        )}
      </div>
      {status}
      {promptedSelection && (
        <RewordPromptDialog
          busy={store.rewording}
          onCancel={() => {
            const selection = promptedSelection;
            setPromptedSelection(undefined);
            restoreSelection(selection);
          }}
          onSubmit={(prompt) => void reword(promptedSelection, prompt)}
        />
      )}
    </div>
  );
  return (
    <WidgetSlotLayout enabled={Boolean(widgets)}>
      {widgets?.top}
      <div className="flex min-h-0 min-w-0 flex-1">
        {widgets?.left}
        <div
          ref={layoutRef}
          data-slot="chat"
          data-composer-focus-enabled={composerVisible && !activatingDraft && composerFocusEnabled}
          onKeyDownCapture={handleMessageSelectionKey}
          className={cn(
            "relative grid h-full w-full max-w-full min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)_auto] overflow-hidden",
            compact && "chat-layout-compact",
            className,
          )}
        >
          <ContentTransition
            contentKey={transcriptTransition?.contentKey ?? store.id}
            requestedKey={transcriptTransition?.requestedKey}
            ready={transcriptTransition?.ready}
            enabled={Boolean(transcriptTransition)}
          >
            <ChatTranscript
              store={store}
              onBottomNavigationChange={setBottomNavigation}
              annotationSubmitFocusRef={composerFocusEnabled ? composerInputRef : undefined}
              behavior={
                transcriptBehavior?.canReplyToMessage && composerVisible
                  ? {
                      ...transcriptBehavior,
                      onReplyToMessage: (entryId) => {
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
                  : transcriptBehavior
              }
              empty={empty}
              footer={footer}
              error={error}
              key={store.id}
            />
          </ContentTransition>
          {!composerVisible && store.scheduledMessageInteraction.messages.length > 0 && (
            <div className="border-t border-border bg-background px-6 py-2 max-[620px]:px-2.5">
              <ScheduledPrompts store={store.scheduledMessageInteraction} />
            </div>
          )}
          {composer}
        </div>
        {widgets?.right}
      </div>
      {widgets?.bottom}
    </WidgetSlotLayout>
  );
});
