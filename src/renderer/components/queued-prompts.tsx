import { useRef, useState } from "react";
import { QueuedPromptPopover } from "./queued-prompt-popover";
import { QueuedAttachmentIndicator } from "./queued-attachment-indicator";
import { observer } from "r-state-tree/react";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import {
  BotIcon,
  ChatIcon,
  AttentionIcon,
  ClockIcon,
  EditIcon,
  ForkIcon,
  InboxIcon,
  PauseIcon,
  PlayIcon,
  RemoveIcon,
} from "@/components/ui/icons";
import { IconIndicator } from "@/components/ui/icon-indicator";
import { IconButton } from "@/components/ui/icon-button";
import { LoadingSpinner } from "@/components/ui/loading-state";
import { ReorderControls } from "@/components/ui/reorder-controls";
import { cn } from "@/lib/utils";
import type { ChatStore, QueuedPrompt } from "../stores/ChatStore";
import { describeScheduledOrigin } from "../../utils/scheduled-message-time";
import { queuedPromptTitle } from "../lib/queued-prompts";
import { describedTooltip } from "./ui/tooltip";

const provenanceLabel = {
  agent: "Agent-generated message",
  attention: "Needs attention item",
  automatic: "Automatic update from Cake",
} as const;

const queueRowKey = (entry: QueuedPrompt) => entry.turnId ?? entry.itemId ?? entry.id;

/** Rows of waiting messages by delivery lane, for the queue and for the list of background activity. */
const QueuedPromptLanes = observer(function QueuedPromptLanes({
  store,
  entries,
  openedPrompt,
  setOpenedPrompt,
  showHeaders,
  fullTitles = false,
}: {
  store: ChatStore;
  showHeaders: boolean;
  /** Titles take two lines instead of one. */
  fullTitles?: boolean;
} & ReturnType<typeof useOpenedPrompt>) {
  /** Takes the place of closing the open popover while it saves or records. */
  const dismissOpened = useRef<(() => void) | undefined>(undefined);
  return (
    <>
      {(["steering", "queued"] as const).map((state) => {
        const laneEntries = entries.filter((entry) => entry.state === state);
        if (!laneEntries.length) return null;
        // Positions count the whole lane, which the queue and that list share.
        const lane = store.queuedPrompts.filter((entry) => entry.state === state);
        const admitted = lane.filter((entry) => !entry.pending);
        return (
          <div
            key={state}
            role="group"
            aria-label={state === "steering" ? "Steering" : "Queued"}
            className={cn(
              "flex shrink-0 flex-col gap-1",
              state === "queued" &&
                entries.some((entry) => entry.state === "steering") &&
                "border-t border-border pt-2",
            )}
          >
            {showHeaders && (
              <div className="px-2 text-xs font-medium text-muted-foreground">
                {state === "steering" ? "Steering" : "Queued"}
              </div>
            )}
            {laneEntries.map((entry) => {
              const promptKey = queueRowKey(entry);
              const position = admitted.findIndex((item) => item.id === entry.id) + 1;
              const title = queuedPromptTitle(entry);
              const { label } = title;
              const scheduled = entry.scheduled
                ? describeScheduledOrigin(entry.scheduled)
                : undefined;
              return (
                <Popover
                  key={promptKey}
                  open={openedPrompt?.id === promptKey}
                  onOpenChange={(open) => {
                    if (dismissOpened.current) dismissOpened.current();
                    else
                      setOpenedPrompt(open ? { id: promptKey, editing: false, entry } : undefined);
                  }}
                >
                  <div
                    className={cn(
                      "flex min-w-0 items-center gap-1 rounded-md bg-muted/40 px-2 py-1.5 text-xs motion-safe:animate-arrive",
                      fullTitles && "flex-wrap",
                    )}
                    role="listitem"
                  >
                    <QueuedAttachmentIndicator attachments={title.attachments} />
                    <PopoverTrigger
                      variant="ghost"
                      className={cn(
                        "h-7 min-w-0 flex-1 justify-start gap-1.5 rounded-sm p-0 text-left text-sm font-normal text-foreground hover:bg-transparent",
                        // On a phone the actions move below the title.
                        fullTitles && "h-auto min-h-7 flex-[1_1_14rem] whitespace-normal",
                      )}
                      aria-label={`View queued message: ${label}`}
                      aria-describedby={entry.processing ? `queue-status-${promptKey}` : undefined}
                    >
                      {entry.source && (
                        <span
                          className="shrink-0 text-muted-foreground"
                          data-tooltip={`Message from ${entry.source.sender.title}`}
                          aria-label={`Message from ${entry.source.sender.title}`}
                        >
                          <ChatIcon size={13} />
                        </span>
                      )}
                      {scheduled && (
                        <span
                          className="shrink-0 text-muted-foreground"
                          {...describedTooltip(scheduled.detail)}
                          aria-label={`Scheduled message: ${scheduled.summary}`}
                        >
                          <ClockIcon />
                        </span>
                      )}
                      <span
                        className={cn(
                          "min-w-0",
                          !title.more && "flex-1",
                          // A whole report can be one message; the row opens it.
                          fullTitles ? "line-clamp-2 [overflow-wrap:anywhere]" : "truncate",
                        )}
                      >
                        {title.text}
                      </span>
                      {title.more && (
                        <span className="shrink-0 text-muted-foreground">{title.more}</span>
                      )}
                    </PopoverTrigger>
                    <div className="ml-auto flex shrink-0 items-center gap-x-2">
                      {(entry.pending || entry.state === "steering") && (
                        <span
                          id={entry.processing ? `queue-status-${promptKey}` : undefined}
                          role="status"
                          className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground"
                        >
                          <span aria-hidden="true" className="flex">
                            {entry.processing ? <LoadingSpinner /> : <ClockIcon />}
                          </span>
                          <span
                            className={
                              entry.processing || entry.unsent || !entry.pending
                                ? undefined
                                : "sr-only @min-[30rem]/queue:not-sr-only"
                            }
                          >
                            {entry.processing
                              ? "Processing…"
                              : entry.unsent
                                ? entry.unsent === "waiting"
                                  ? "Waiting to send"
                                  : "Cancelling…"
                                : entry.pending
                                  ? entry.state === "queued"
                                    ? "Queueing…"
                                    : "Sending…"
                                  : "Waiting for agent"}
                          </span>
                        </span>
                      )}
                      <div className="ml-auto flex shrink-0 items-center gap-0.5">
                        {store.canReorderQueuedPrompt && lane.length > 1 && (
                          <ReorderControls
                            label={label}
                            position={position}
                            count={admitted.length}
                            disabled={position === 0}
                            onMove={(position) =>
                              void store.reorderQueuedPrompt(entry.id, position)
                            }
                          />
                        )}
                        {(entry.state === "steering" || !store.nativeControls) &&
                          store.canStopAndSendQueuedPrompt && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 font-normal"
                              disabled={entry.pending}
                              data-tooltip={
                                store.nativeControls
                                  ? "Stop current response and send now"
                                  : "Send now"
                              }
                              aria-label={
                                store.nativeControls
                                  ? `Stop and send now: ${label}`
                                  : `Send now: ${label}`
                              }
                              aria-description={
                                store.nativeControls
                                  ? "Stops the current response and sends this message immediately."
                                  : undefined
                              }
                              onClick={() => void store.stopAndSendQueuedPrompt(entry.id)}
                            >
                              Send now
                            </Button>
                          )}
                        {entry.state === "queued" &&
                          store.canSteerQueuedPrompt &&
                          !entry.command && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 font-normal"
                              disabled={entry.pending}
                              data-tooltip="Send now as steering"
                              aria-label={`Send now as steering: ${label}`}
                              onClick={() => void store.steerQueuedPrompt(entry.id)}
                            >
                              <span className="hidden @min-[24rem]/queue:inline">
                                Send as steering
                              </span>
                              <span className="@min-[24rem]/queue:hidden">Steer</span>
                            </Button>
                          )}
                        {store.canSendQueuedToSideChat(entry) && (
                          <IconButton
                            iconSize="inline"
                            tooltip="Send to side chat"
                            ariaLabel={`Send to side chat: ${label}`}
                            disabled={store.sendingQueuedToSideChat}
                            onClick={() => void store.sendQueuedToSideChat(entry.id)}
                          >
                            <ForkIcon />
                          </IconButton>
                        )}
                        {entry.provenance ? (
                          <IconIndicator label={provenanceLabel[entry.provenance]}>
                            {entry.provenance === "agent" ? (
                              <BotIcon />
                            ) : entry.provenance === "attention" ? (
                              <AttentionIcon />
                            ) : (
                              <InboxIcon />
                            )}
                          </IconIndicator>
                        ) : entry.editable !== false && store.canEditQueuedPrompt ? (
                          <IconButton
                            iconSize="inline"
                            disabled={entry.pending}
                            tooltip="Edit"
                            ariaLabel={`Edit queued prompt: ${label}`}
                            onClick={() => setOpenedPrompt({ id: promptKey, editing: true, entry })}
                          >
                            <EditIcon />
                          </IconButton>
                        ) : null}
                        {store.canRemoveQueuedPrompt && (
                          <IconButton
                            iconSize="inline"
                            disabled={entry.unsent === "taking-back"}
                            tooltip={entry.unsent === "waiting" ? "Take back" : "Cancel message"}
                            ariaLabel={`Cancel ${entry.state === "steering" ? "steering" : "queued message"}: ${label}`}
                            onClick={() => {
                              if (entry.processing && openedPrompt?.id === promptKey)
                                setOpenedPrompt(undefined);
                              store.removeQueuedPrompt(entry.id);
                            }}
                          >
                            <RemoveIcon />
                          </IconButton>
                        )}
                      </div>
                    </div>
                  </div>
                  {openedPrompt?.id === promptKey && (
                    <QueuedPromptPopover
                      store={store}
                      entry={entry}
                      initiallyEditing={openedPrompt.editing}
                      onClose={() => setOpenedPrompt(undefined)}
                      onInteractionChange={(dismiss) => {
                        dismissOpened.current = dismiss;
                      }}
                    />
                  )}
                </Popover>
              );
            })}
          </div>
        );
      })}
    </>
  );
});

function useOpenedPrompt(prompts: readonly QueuedPrompt[]) {
  const [openedPrompt, setOpenedPrompt] = useState<{
    id: string;
    editing: boolean;
    entry: QueuedPrompt;
  }>();
  // Keep an open editor alive when the runtime consumes/removes its row. Never
  // turn the retained text into another queued item or the current composer draft.
  const entries = [...prompts];
  if (openedPrompt && !entries.some((entry) => queueRowKey(entry) === openedPrompt.id))
    entries.push(openedPrompt.entry);
  return { entries, openedPrompt, setOpenedPrompt };
}

const laneCount = (prompts: readonly QueuedPrompt[]) =>
  new Set(prompts.map((entry) => entry.state)).size;

/** The user’s steering and queued delivery lanes above the composer. */
export const QueuedPrompts = observer(function QueuedPrompts({ store }: { store: ChatStore }) {
  const prompts = store.ownQueuedPrompts;
  const opened = useOpenedPrompt(prompts);
  // Also when only messages from others wait: they are listed elsewhere, and a pause always
  // needs a visible way to end it.
  const paused = store.queuePaused && store.canChangeQueuePause;
  if (opened.entries.length === 0 && !paused) return null;
  return (
    <div className="flex flex-col border-b border-border px-1.5 py-1">
      {paused && (
        <div className="flex items-center justify-between gap-2 pl-2 text-xs text-muted-foreground">
          <span role="status" className="flex items-center gap-1.5">
            <PauseIcon />
            Queue paused
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 px-2 font-normal"
            onClick={() => void store.setQueuePaused(false)}
          >
            <PlayIcon />
            Resume queue
          </Button>
        </div>
      )}
      {opened.entries.length > 0 && (
        <div
          className="@container/queue flex max-h-[min(15rem,25dvh)] flex-col gap-2 overflow-y-auto overscroll-contain"
          role="list"
          aria-label="Queued prompts"
        >
          <QueuedPromptLanes store={store} {...opened} showHeaders={laneCount(prompts) > 1} />
        </div>
      )}
    </div>
  );
});

/** The messages in the list of background activity: every one from another session, a worker or Cake. */
export const IncomingPrompts = observer(function IncomingPrompts({ store }: { store: ChatStore }) {
  const prompts = store.incomingPrompts;
  return (
    <div className="@container/queue flex flex-col gap-2" role="list" aria-label="Waiting messages">
      <QueuedPromptLanes
        store={store}
        {...useOpenedPrompt(prompts)}
        showHeaders={laneCount(prompts) > 1}
        fullTitles
      />
    </div>
  );
});
