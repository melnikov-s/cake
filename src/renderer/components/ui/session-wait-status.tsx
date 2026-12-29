import type { ReactNode } from "react";
import { mergeQueueActivityLabels, useMinutesUntil } from "../../lib/merge-queue-status";
import { sessionWaitLabel, type SessionWait } from "../../lib/session-wait";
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
  const minutes = useMinutesUntil(queued?.startsAt);
  const label = sessionWaitLabel(wait);
  const progress = queued?.activity
    ? mergeQueueActivityLabels[queued.activity].toLowerCase()
    : minutes === undefined
      ? undefined
      : `${minutes} min`;
  const fullProgress = minutes === undefined ? progress : `starts in ${minutes} min`;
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

/** Takes the place of the status dot. Its shape tells it apart, so it needs no color of its own. */
export function MergeQueueIndicator({ reason }: { reason?: string }) {
  const label = "In merge queue";
  return (
    <span
      role="img"
      data-slot="merge-queue-indicator"
      className="flex text-muted-foreground"
      aria-label={label}
      title={reason ?? label}
    >
      <IconSizeProvider size="inline">
        <MergeIcon />
      </IconSizeProvider>
    </span>
  );
}
