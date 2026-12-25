import type { UiPart } from "../../contracts/conversations/session-contract";
import { Badge } from "./ui/badge";
import { IconSizeProvider } from "./ui/icon-size";
import { AttentionIcon, TodoIcon } from "./ui/icons";

/** The user opened a to-do from the chat. It stands where a message of theirs would. */
export function OpenedTodoBadge({
  part,
  title,
}: {
  part: Extract<UiPart, { kind: "context" }>;
  title: string | undefined;
}) {
  const attention = part.openedFrom === "attention";
  return (
    <div data-slot="task-discussion" className="flex w-full min-w-0 justify-end">
      <Badge
        className="max-w-[min(85%,40rem)] min-w-0"
        title={[title, part.openedReason].filter(Boolean).join(" — ") || undefined}
      >
        <span aria-hidden="true" className={attention ? "shrink-0 text-attention-ink" : "shrink-0"}>
          <IconSizeProvider size="inline">
            {attention ? <AttentionIcon /> : <TodoIcon />}
          </IconSizeProvider>
        </span>
        <span className="min-w-0 truncate">
          {part.title}
          {title && (
            <>
              {" · "}
              <span className="text-foreground">{title}</span>
            </>
          )}
        </span>
      </Badge>
    </div>
  );
}
