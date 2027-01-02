import { cn } from "@/lib/utils";
import { Button } from "./button";
import type { ReactNode } from "react";
import { ChevronIcon } from "./icons";
import { IconButton } from "./icon-button";

/** Clean sticky section heading for a conversation topic or linked to-do. */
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
  if (!start) return null;
  return (
    <div
      data-slot={onOpen ? "task-section-label" : "conversation-section-label"}
      className={cn(
        "group/task-heading col-start-1 row-start-1 mb-3 flex min-w-0 items-center gap-1.5 border-b border-hairline pb-2",
        topicTitle && "@max-md/transcript:grid @max-md/transcript:grid-cols-[auto_auto_auto_1fr]",
      )}
    >
      {topicTitle && (
        <h3
          data-tooltip={topicTitle}
          className="col-span-full min-w-0 truncate text-sm leading-snug font-semibold text-foreground"
        >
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
          data-tooltip={openLabel}
          aria-label={openLabel}
          className={cn(
            "h-auto min-w-0 justify-start px-0 py-0.5 text-left text-xs font-medium leading-snug text-foreground/85 hover:bg-transparent hover:text-foreground hover:underline",
            topicTitle && "shrink-0 rounded-sm border border-hairline px-1.5 text-muted-foreground",
          )}
        >
          <span className="min-w-0 truncate">{topicTitle ? "To-do" : title}</span>
        </Button>
      ) : (
        <h3
          data-tooltip={title}
          className="min-w-0 truncate text-xs leading-snug font-medium text-foreground/85"
        >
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
            "size-6 text-muted-foreground hover:text-foreground",
            (onOpen || !completion) && "ml-auto",
          )}
        >
          <ChevronIcon className={cn(!expanded && "-rotate-90")} />
        </IconButton>
      )}
    </div>
  );
}
