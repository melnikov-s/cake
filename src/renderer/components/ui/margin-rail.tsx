import { cn } from "@/lib/utils";
import { Button } from "./button";
import type { ReactNode } from "react";
import { ChevronIcon } from "./icons";
import { IconButton } from "./icon-button";

/** An unbordered task heading above the section's message rule. */
export function MarginRail({
  title,
  topicTitle,
  label,
  completion,
  start,
  onOpen,
  openLabel = `Show in To-do: ${title}`,
  expanded,
  onToggle,
  showRail = true,
}: {
  title: string;
  topicTitle?: string;
  label?: ReactNode;
  completion?: ReactNode;
  start: boolean;
  onOpen?(): void;
  openLabel?: string;
  expanded: boolean;
  onToggle?(): void;
  showRail?: boolean;
}) {
  return (
    <>
      {expanded && showRail && (
        <div
          data-slot="margin-rail"
          aria-hidden="true"
          className={cn(
            "pointer-events-none -left-3 border-l-2 border-hairline",
            start
              ? "relative col-start-1 row-start-2 -mb-5 in-[.chat-layout-compact]:-mb-3.5"
              : "absolute inset-y-0",
          )}
        />
      )}
      {start && (
        <div
          data-slot={onOpen ? "task-section-label" : "conversation-section-label"}
          className={cn(
            "group/task-heading col-start-1 row-start-1 mb-3 -ml-3 flex min-w-0 items-center gap-1.5 border-b border-hairline-subtle/75 pb-2",
            topicTitle &&
              "@max-md/transcript:grid @max-md/transcript:grid-cols-[auto_auto_auto_1fr]",
          )}
        >
          {topicTitle && (
            <h3 className="col-span-full min-w-0 wrap-anywhere text-sm leading-snug font-semibold">
              {topicTitle}
            </h3>
          )}
          {label}
          {onOpen ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={(event) => {
                event.stopPropagation();
                onOpen();
              }}
              title={openLabel}
              aria-label={openLabel}
              className={cn(
                "h-auto min-w-0 justify-start whitespace-normal px-0 py-0.5 text-left text-xs font-medium leading-snug text-muted-foreground hover:bg-transparent hover:text-foreground hover:underline",
                topicTitle && "shrink-0 rounded-sm border border-hairline-subtle px-1.5",
              )}
            >
              <span className="min-w-0 wrap-anywhere">{topicTitle ? "To-do" : title}</span>
            </Button>
          ) : (
            <h3 className="min-w-0 text-xs leading-snug font-medium wrap-anywhere text-muted-foreground">
              {title}
            </h3>
          )}
          {completion}
          {onToggle && (
            <IconButton
              iconSize="inline"
              data-slot="task-section-disclosure"
              tooltip={`${expanded ? "Collapse" : "Expand"} conversation: ${title}`}
              ariaLabel={title}
              aria-expanded={expanded}
              onClick={onToggle}
              className={cn(
                "size-6 text-muted-foreground/75 hover:text-foreground",
                (onOpen || !completion) && "ml-auto",
              )}
            >
              <ChevronIcon className={cn(!expanded && "-rotate-90")} />
            </IconButton>
          )}
        </div>
      )}
    </>
  );
}
