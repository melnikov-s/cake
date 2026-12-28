import type { ReactNode } from "react";
import { mergeQueueActivityLabels, useMinutesUntil } from "../../lib/merge-queue-status";
import type { SessionWait } from "../../lib/session-wait";

/**
 * Takes the place of the last activity time. Only this leaf follows the queue's countdown. In a
 * narrow list the minutes and `children` wrap out of its single line, so none is cut in half.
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
  const label = !queued
    ? "Waiting on you"
    : queued.activity
      ? mergeQueueActivityLabels[queued.activity]
      : "In merge queue";
  return (
    <span className="flex h-[1lh] max-w-full shrink-0 flex-wrap gap-x-2 overflow-hidden text-xs tabular-nums">
      <span
        data-slot="session-wait"
        className="flex h-[1lh] max-w-full flex-wrap gap-x-1 overflow-hidden text-muted-foreground"
        title={minutes === undefined ? reason : `Starts in ${minutes} min`}
      >
        <span>{label}</span>
        {minutes !== undefined && <span> · {minutes} min</span>}
      </span>
      {children}
    </span>
  );
}
