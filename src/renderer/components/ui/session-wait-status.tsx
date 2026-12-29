import type { ReactNode } from "react";
import { missingSessionsLabel } from "../../../utils/next-merge-batch";
import { mergeQueueActivityLabels, useTimeLeft } from "../../lib/merge-queue-status";
import { sessionWaitLabel, type MergeQueueWait, type SessionWait } from "../../lib/session-wait";
import { cn } from "../../lib/utils";
import { IconSizeProvider } from "./icon-size";
import { MergeIcon } from "./icons";

/**
 * Takes the place of the last activity time. Only this leaf follows the queue's countdown. In a
 * narrow list the queue's progress and `children` wrap out of its single line, so none is cut in
 * half.
 */
export function SessionWaitStatus({
  wait,
  reason,
  children,
}: {
  wait: SessionWait;
  reason?: string;
  children?: ReactNode;
}) {
  const queued = wait.for === "merge-queue" ? wait : undefined;
  const left = useTimeLeft(queued?.startsAt);
  const label = sessionWaitLabel(wait);
  const progress = queued?.merged
    ? "closing"
    : queued?.activity
      ? mergeQueueActivityLabels[queued.activity].toLowerCase()
      : left === ""
        ? "starting"
        : queued?.missingSessions === undefined
          ? left
          : `needs ${queued.missingSessions} more`;
  const fullProgress =
    queued?.missingSessions !== undefined && !queued.activity
      ? missingSessionsLabel(queued.missingSessions).toLowerCase()
      : left && !queued?.activity
        ? `starts in ${left}`
        : progress;
  return (
    <span className="flex h-[1lh] max-w-full shrink-0 flex-wrap gap-x-2 overflow-hidden text-xs tabular-nums">
      <span
        data-slot="session-wait"
        className="flex h-[1lh] max-w-full flex-wrap gap-x-1 overflow-hidden text-muted-foreground"
        title={reason ?? (fullProgress ? `${label} · ${fullProgress}` : label)}
      >
        <span className="max-w-full truncate">{label}</span>
        {progress && <span> · {progress}</span>}
      </span>
      {children}
    </span>
  );
}

/**
 * Takes the place of the status dot. A ring turns around the icon while the batch of the session
 * runs. With reduced motion it stands still, and its gap still tells it from work that waits.
 */
export function MergeQueueIndicator({ wait }: { wait: MergeQueueWait }) {
  const { activity, merged, stopped } = wait;
  const label = stopped
    ? "In merge queue"
    : activity
      ? `${sessionWaitLabel(wait)} · ${mergeQueueActivityLabels[activity].toLowerCase()}`
      : `${sessionWaitLabel(wait)}${merged ? " · closing" : ""}`;
  return (
    <span
      role="img"
      data-slot="merge-queue-indicator"
      data-running={activity ? "" : undefined}
      className={cn("relative flex", activity ? "text-accent" : "text-muted-foreground")}
      aria-label={label}
      title={stopped ?? label}
    >
      <IconSizeProvider size="inline">
        <MergeIcon />
      </IconSizeProvider>
      {activity && (
        <span className="absolute -inset-[3px] rounded-full border border-current/25 border-t-current motion-safe:animate-spin [animation-duration:3s]" />
      )}
    </span>
  );
}
