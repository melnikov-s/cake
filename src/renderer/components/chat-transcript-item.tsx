import { memo, useRef } from "react";
import { SeenMessages } from "./seen-messages";
import { TaskSectionRail } from "./task-section-rail";
import { LoadingState } from "@/components/ui/loading-state";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { cn } from "../lib/utils";
import { BackgroundWorkRow } from "./background-work";
import { ActivityGroup } from "./work-log-activity-group";
import { ReviewRunMessage } from "./chat-transcript-elements";
import { TranscriptPart } from "./chat-transcript-part";
import { TranscriptItemBoundary } from "./transcript-item-boundary";
import type { CanonicalTranscriptBehavior } from "./chat-message";
import {
  transcriptAnchorId,
  transcriptItemParts,
  type TranscriptItem,
} from "../../utils/chat-transcript-items";

interface ChatTranscriptItemProps {
  /** Stable row identity (the React/list key) used for reveals. */
  itemKey: string;
  item: TranscriptItem;
  index: number;
  /** Joined the live transcript just now; read on mount only (see memo comparison). */
  arriving: boolean;
  errorFollowsUser: boolean;
  /** The conversation ends here. */
  last: boolean;
  selected: boolean;
  behavior: CanonicalTranscriptBehavior;
  loadingStartedAt: number | undefined;
  taskSection?: { todoId: string | undefined; key: string; expanded: boolean };
}

function sameParts(left: readonly UiPart[], right: readonly UiPart[]) {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

function sameItem(left: TranscriptItem, right: TranscriptItem) {
  if (left === right) return true;
  if (left.kind !== right.kind || left.id !== right.id) return false;
  if (left.kind === "activity-group" && right.kind === "activity-group")
    return sameParts(left.parts, right.parts);
  if (left.kind === "context-group" && right.kind === "context-group")
    return sameParts(left.parts, right.parts);
  if (left.kind === "background-work" && right.kind === "background-work")
    return sameParts(left.parts, right.parts);
  return left.kind === "loading-state" || left.kind === "history-divider";
}

/** Keeps collection-level streaming updates from re-rendering unchanged transcript items. */
export const ChatTranscriptItem = memo(
  function ChatTranscriptItem({
    itemKey,
    item,
    index,
    arriving,
    errorFollowsUser,
    last,
    selected: containsSelection,
    behavior,
    loadingStartedAt,
    taskSection,
  }: ChatTranscriptItemProps) {
    const row = useRef<HTMLDivElement>(null);
    // Background work marks the selected message in it.
    const selected = containsSelection && item.kind !== "background-work";
    return (
      <div
        ref={row}
        data-slot="transcript-item"
        data-transcript-item-index={index}
        data-transcript-item-key={itemKey}
        data-transcript-anchor-id={transcriptAnchorId(item)}
        data-task-todo-id={taskSection?.expanded ? taskSection.todoId : undefined}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "relative mx-auto w-full max-w-3xl min-w-0 pb-5 has-[[data-slot=artifact-disclosure]]:max-w-6xl in-[.chat-layout-compact]:pb-3.5",
          // A collapsed report is one compact row; expanded prose retains normal spacing.
          "has-[[data-slot=session-message][data-state=closed]]:not-has-[[data-slot=session-message][data-state=open]]:pb-2",
          // Folded task headings are compact list rows, not full message sections.
          taskSection && !taskSection.expanded && "pb-1 in-[.chat-layout-compact]:pb-1",
          // A status line has no room for actions below it that would keep it clear of the activity pill.
          last &&
            (item.kind === "background-work" || item.kind === "loading-state") &&
            "pb-10 touch:pb-12",
          errorFollowsUser && "pt-3",
          arriving && "motion-safe:animate-arrive",
          // The selection ring outlines only the message bubble, not its label or
          // action row. Items without a bubble (tools, groups) ring the whole item.
          selected &&
            "[&_[data-slot=message-content]]:ring-1 [&_[data-slot=message-content]]:ring-accent/60 [&:not(:has([data-slot=message-content]))]:rounded-md [&:not(:has([data-slot=message-content]))]:ring-1 [&:not(:has([data-slot=message-content]))]:ring-accent/60",
        )}
      >
        {taskSection?.todoId && behavior.todos && (
          <TaskSectionRail
            todoId={taskSection.todoId}
            start={false}
            todos={behavior.todos}
            expanded={taskSection.expanded}
            onToggle={() =>
              behavior.todos?.toggleTranscriptSection(taskSection.key, taskSection.todoId!)
            }
          />
        )}
        {(!taskSection || taskSection.expanded) && <SeenMessages item={item} row={row} />}
        <div
          hidden={taskSection && !taskSection.expanded}
          className="col-start-1 row-start-2 min-w-0"
        >
          <TranscriptItemBoundary sessionId={behavior.store.id} part={item}>
            {taskSection && !taskSection.expanded ? null : item.kind === "history-divider" ? (
              <div
                data-slot="history-divider"
                role="separator"
                className="border-t border-border/65"
              />
            ) : item.kind === "background-work" ? (
              <BackgroundWorkRow
                work={item}
                behavior={behavior}
                renderItem={(inner, innerIndex) => (
                  <ChatTranscriptItem
                    key={inner.id}
                    itemKey={inner.id}
                    item={inner}
                    index={innerIndex}
                    arriving={false}
                    errorFollowsUser={false}
                    last={false}
                    selected={
                      containsSelection &&
                      transcriptItemParts(inner).some(
                        ({ id }) => id === behavior.store.transcriptInteraction.selectedMessageId,
                      )
                    }
                    behavior={behavior}
                    loadingStartedAt={undefined}
                  />
                )}
              />
            ) : item.kind === "activity-group" ? (
              <ActivityGroup groupId={item.id} parts={item.parts} behavior={behavior} />
            ) : item.kind === "context-group" ? (
              <div className="flex flex-wrap items-start gap-2" data-slot="context-group">
                {item.parts.map((part) => (
                  <TranscriptPart key={part.id} part={part} behavior={behavior} />
                ))}
              </div>
            ) : item.kind === "loading-state" ? (
              <LoadingState startedAt={loadingStartedAt} />
            ) : item.kind === "review-run" ? (
              <ReviewRunMessage
                run={item}
                onOpen={behavior.onOpenReviewRun}
                inEditor={behavior.editorAvailable}
              />
            ) : (
              <TranscriptPart part={item} userContent={item.userContent} behavior={behavior} />
            )}
          </TranscriptItemBoundary>
        </div>
      </div>
    );
  },
  // `arriving` is deliberately ignored: it only matters for the mount that starts the
  // entrance, and a later re-render dropping the class must not cut the animation short.
  (previous, next) =>
    previous.taskSection?.todoId === next.taskSection?.todoId &&
    previous.taskSection?.key === next.taskSection?.key &&
    previous.taskSection?.expanded === next.taskSection?.expanded &&
    previous.itemKey === next.itemKey &&
    previous.index === next.index &&
    previous.selected === next.selected &&
    previous.errorFollowsUser === next.errorFollowsUser &&
    previous.last === next.last &&
    previous.behavior === next.behavior &&
    sameItem(previous.item, next.item) &&
    (next.item.kind !== "loading-state" || previous.loadingStartedAt === next.loadingStartedAt),
);
