import type { UiPart } from "../../contracts/conversations/session-contract";
import { cn } from "../lib/utils";
import { IconSizeProvider } from "./ui/icon-size";
import { AttentionIcon, ChatIcon, TodoIcon } from "./ui/icons";
import { describedTooltip } from "./ui/tooltip";

/** The user opened a to-do from the chat. A title that does not fit beside the label starts below it. */
export function OpenedTodoRow({
  part,
  title,
}: {
  part: Extract<UiPart, { kind: "context" }>;
  title: string | undefined;
}) {
  const attention = part.openedFrom === "attention";
  return (
    <div
      data-slot="task-discussion"
      className="flex w-fit max-w-full min-w-0 items-start gap-1 text-sm text-muted-foreground"
      {...describedTooltip(part.openedReason)}
    >
      <span
        aria-hidden="true"
        className={cn("flex h-lh shrink-0 items-center", attention && "text-attention-ink")}
      >
        <IconSizeProvider size="inline">
          {attention ? (
            <AttentionIcon />
          ) : part.openedFrom === "discussion" ? (
            <ChatIcon size={14} />
          ) : (
            <TodoIcon />
          )}
        </IconSizeProvider>
      </span>
      <span className="flex min-w-0 flex-wrap gap-x-1">
        <span>
          {part.title}
          {title && ": "}
        </span>
        {title && (
          <span className="min-w-0 font-medium wrap-anywhere text-foreground">{title}</span>
        )}
      </span>
    </div>
  );
}
