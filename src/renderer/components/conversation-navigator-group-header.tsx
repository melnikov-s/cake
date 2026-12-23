import { useId, type ReactNode } from "react";
import type { SessionActivity } from "../lib/session-activity";
import { cn } from "../lib/utils";
import { SessionActivityIndicator, sessionActivityLabel } from "./session-activity-indicator";
import { Button } from "./ui/button";
import { ChevronIcon } from "./ui/icons";

/**
 * Collapsible Workspace source-list header. Session groups can show a quiet count
 * and the most urgent hidden row state in the same column as row status dots.
 */
export function ConversationNavigatorGroupHeader({
  label,
  icon,
  count,
  expanded,
  hiddenActivity,
  collapsedSummary,
  actions,
  onToggle,
}: {
  /** Omit to show only the actions, in the place they hold beside a heading. */
  label?: string;
  icon?: ReactNode;
  count?: number;
  expanded: boolean;
  hiddenActivity?: SessionActivity;
  collapsedSummary?: string;
  actions?: ReactNode;
  onToggle?(): void;
}) {
  const descriptionId = useId();
  const activity = onToggle && !expanded ? hiddenActivity : undefined;
  const summary = onToggle && !expanded ? collapsedSummary : undefined;
  const describedBy = count !== undefined || activity || summary ? descriptionId : undefined;
  const inset = "items-center gap-1 pl-2.5";
  const content = (
    <>
      <span aria-hidden="true" className="flex w-3 shrink-0 justify-center">
        {onToggle && <ChevronIcon className={cn(!expanded && "-rotate-90")} />}
      </span>
      {icon && (
        <span aria-hidden="true" className="flex w-6 shrink-0 items-center justify-center">
          {icon}
        </span>
      )}
      {summary ? (
        <span
          id={descriptionId}
          data-slot="group-count"
          className="min-w-0 text-left text-balance whitespace-normal tabular-nums"
        >
          {summary}
        </span>
      ) : (
        <>
          <span className="min-w-0 truncate">{label}</span>
          {count !== undefined && (
            <span
              data-slot="group-count"
              aria-hidden="true"
              className="font-normal tabular-nums text-muted-foreground/70"
            >
              {count}
            </span>
          )}
        </>
      )}
      {activity && (
        <span className="ml-auto flex size-6 shrink-0 items-center justify-center">
          <SessionActivityIndicator activity={activity} />
        </span>
      )}
    </>
  );
  return (
    <div className="mt-2 flex min-h-7 items-center">
      {label === undefined ? (
        <div className="flex-1" />
      ) : (
        <h3
          aria-label={label}
          aria-describedby={onToggle ? undefined : describedBy}
          className={cn(
            "min-w-0 flex-1",
            !onToggle && ["flex pr-2 text-xs font-medium text-muted-foreground", inset],
          )}
        >
          {onToggle ? (
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                "w-full min-w-0 justify-start pr-0.5",
                inset,
                summary && "h-auto min-h-7",
              )}
              iconSize="inline"
              aria-label={label}
              aria-describedby={describedBy}
              aria-expanded={expanded}
              onClick={onToggle}
            >
              {content}
            </Button>
          ) : (
            content
          )}
          {!summary && describedBy && (
            <span id={descriptionId} hidden>
              {[
                count === undefined
                  ? undefined
                  : `${count} ${count === 1 ? "session" : "sessions"}`,
                activity && sessionActivityLabel(activity),
              ]
                .filter(Boolean)
                .join(", ")}
            </span>
          )}
        </h3>
      )}
      {actions && <div className="shrink-0">{actions}</div>}
    </div>
  );
}
