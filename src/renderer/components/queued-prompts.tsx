import { useRef, useState } from "react";
import { QueuedPromptPopover } from "./queued-prompt-popover";
import { QueuedAttachmentIndicator } from "./queued-attachment-indicator";
import { labelModelReferences } from "../../contracts/model-presets/model-reference";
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
  RemoveIcon,
} from "@/components/ui/icons";
import { IconIndicator } from "@/components/ui/icon-indicator";
import { IconButton } from "@/components/ui/icon-button";
import { LoadingSpinner } from "@/components/ui/loading-state";
import { ReorderControls } from "@/components/ui/reorder-controls";
import { ScheduledGroup } from "@/components/scheduled-prompts";
import { cn } from "@/lib/utils";
import type { ChatStore, QueuedPrompt } from "../stores/ChatStore";
import { describeScheduledOrigin } from "../../utils/scheduled-message-time";
import { queuedPromptText } from "../lib/queued-prompts";

const provenanceLabel = {
  agent: "Agent-generated message",
  attention: "Needs attention item",
  automatic: "Automatic update from Cake",
} as const;

const queueRowKey = (entry: QueuedPrompt) => entry.turnId ?? entry.itemId ?? entry.id;

/** One sender-neutral pending list above the composer: steering, then queued delivery
 * lanes, then Cake-owned scheduled messages. */
export const QueuedPrompts = observer(function QueuedPrompts({ store }: { store: ChatStore }) {
  const [openedPrompt, setOpenedPrompt] = useState<{
    id: string;
    editing: boolean;
    entry: QueuedPrompt;
  }>();
  // Keep an open editor alive when the runtime consumes/removes its row. Never
  // turn the retained text into another queued item or the current composer draft.
  const entries = [...store.queuedPrompts];
  if (openedPrompt && !entries.some((entry) => queueRowKey(entry) === openedPrompt.id))
    entries.push(openedPrompt.entry);
  const interaction = useRef(false);
  const scheduled = store.scheduledMessageInteraction;
  const showCategoryHeaders =
    Number(store.queuedPrompts.some((entry) => entry.state === "steering")) +
      Number(store.queuedPrompts.some((entry) => entry.state === "queued")) +
      Number(scheduled.messages.length > 0) >
    1;
  if (entries.length === 0 && scheduled.messages.length === 0) return null;
  return (
    <>
      <div
        className="@container/queue flex max-h-[min(15rem,25dvh)] flex-col gap-2 overflow-y-auto overscroll-contain border-b border-border px-1.5 py-1"
        role="list"
        aria-label="Queued prompts"
      >
        {(["steering", "queued"] as const).map((state) => {
          const laneEntries = entries.filter((entry) => entry.state === state);
          if (!laneEntries.length) return null;
          const admitted = laneEntries.filter((entry) => !entry.pending);
          return (
            <div
              key={state}
              role="group"
              aria-label={state === "steering" ? "Steering" : "Queued"}
              className={cn(
                "flex shrink-0 flex-col gap-1",
                state === "queued" &&
                  store.queuedPrompts.some((entry) => entry.state === "steering") &&
                  "border-t border-border pt-2",
              )}
            >
              {showCategoryHeaders && (
                <div className="px-2 text-xs font-medium text-muted-foreground">
                  {state === "steering" ? "Steering" : "Queued"}
                </div>
              )}
              {laneEntries.map((entry) => {
                const promptKey = queueRowKey(entry);
                const label =
                  labelModelReferences(queuedPromptText(entry)) ||
                  `${entry.attachments.length} attachment${entry.attachments.length === 1 ? "" : "s"}`;
                const scheduled = entry.scheduled
                  ? describeScheduledOrigin(entry.scheduled)
                  : undefined;
                return (
                  <Popover
                    key={promptKey}
                    open={openedPrompt?.id === promptKey}
                    onOpenChange={(open) => {
                      if (!interaction.current)
                        setOpenedPrompt(
                          open ? { id: promptKey, editing: false, entry } : undefined,
                        );
                    }}
                  >
                    <div
                      className="flex min-w-0 items-center gap-1 rounded-md bg-muted/40 px-2 py-1.5 text-xs motion-safe:animate-arrive"
                      role="listitem"
                    >
                      <QueuedAttachmentIndicator attachments={entry.attachments} />
                      <PopoverTrigger
                        variant="ghost"
                        className="h-7 min-w-0 flex-1 justify-start gap-1.5 rounded-sm p-0 text-left text-sm font-normal text-foreground hover:bg-transparent"
                        aria-label={`View queued message: ${label}`}
                        aria-describedby={
                          entry.processing ? `queue-status-${promptKey}` : undefined
                        }
                      >
                        {entry.source && (
                          <span
                            className="shrink-0 text-muted-foreground"
                            title={`Message from ${entry.source.sender.title}`}
                            aria-label={`Message from ${entry.source.sender.title}`}
                          >
                            <ChatIcon size={13} />
                          </span>
                        )}
                        {scheduled && (
                          <span
                            className="shrink-0 text-muted-foreground"
                            title={scheduled.detail}
                            aria-label={`Scheduled message: ${scheduled.summary}`}
                          >
                            <ClockIcon />
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                      </PopoverTrigger>
                      <div className="flex shrink-0 items-center gap-x-2">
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
                                entry.processing || entry.unsent
                                  ? undefined
                                  : "sr-only @min-[30rem]/queue:not-sr-only"
                              }
                            >
                              {entry.processing
                                ? "Processing…"
                                : entry.unsent
                                  ? entry.unsent === "waiting"
                                    ? "Waiting to send"
                                    : "Taking back…"
                                  : entry.pending
                                    ? entry.state === "queued"
                                      ? "Queueing…"
                                      : "Sending…"
                                    : "Waiting for agent"}
                            </span>
                          </span>
                        )}
                        <div className="ml-auto flex shrink-0 items-center gap-0.5">
                          {store.canReorderQueuedPrompt && laneEntries.length > 1 && (
                            <ReorderControls
                              label={label}
                              position={admitted.indexOf(entry) + 1}
                              count={admitted.length}
                              disabled={entry.pending}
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
                                title={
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
                                title="Send now as steering"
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
                              onClick={() =>
                                setOpenedPrompt({ id: promptKey, editing: true, entry })
                              }
                            >
                              <EditIcon />
                            </IconButton>
                          ) : null}
                          {store.canRemoveQueuedPrompt && (
                            <IconButton
                              iconSize="inline"
                              disabled={
                                entry.pending && !entry.processing && entry.unsent !== "waiting"
                              }
                              tooltip={entry.unsent ? "Take back" : "Cancel message"}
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
                        onInteractionChange={(active) => {
                          interaction.current = active;
                        }}
                      />
                    )}
                  </Popover>
                );
              })}
            </div>
          );
        })}
        <ScheduledGroup store={scheduled} othersPending={store.queuedPrompts.length > 0} />
      </div>
    </>
  );
});
