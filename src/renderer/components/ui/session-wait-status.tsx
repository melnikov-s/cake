import { workingSessionsLabel } from "../../../utils/next-merge-batch";
import { mergeQueueActivityLabels, useTimeLeft } from "../../lib/merge-queue-status";
import {
  sessionHoldReason,
  sessionWaitLabel,
  type MergeQueueWait,
  type SessionWait,
} from "../../lib/session-wait";
import { cn } from "../../lib/utils";
import { IconSizeProvider } from "./icon-size";
import { MergeIcon } from "./icons";

/** Only this leaf follows the countdown. Drop progress as a unit before shortening the label. */
export function SessionWaitStatus({ wait, reason }: { wait: SessionWait; reason?: string }) {
  const queued = wait.for === "merge-queue" ? wait : undefined;
  const left = useTimeLeft(queued?.startsAt);
  const label = sessionWaitLabel(wait);
  const progress = queued?.merged
    ? "closing"
    : queued?.activity
      ? mergeQueueActivityLabels[queued.activity].toLowerCase()
      : left === ""
        ? "starting"
        : left;
  const fullProgress =
    left && !queued?.activity
      ? queued?.workingSessions
        ? `${workingSessionsLabel(queued.workingSessions).toLowerCase()}, up to ${left}`
        : `starts in ${left}`
      : progress;
  return (
    <span
      data-slot="session-wait"
      className="flex h-[1lh] min-w-0 flex-wrap gap-x-1 overflow-hidden text-xs tabular-nums text-muted-foreground"
      aria-description={reason ?? (fullProgress === progress ? undefined : fullProgress)}
      data-tooltip={reason ?? (fullProgress ? `${label} · ${fullProgress}` : label)}
    >
      <span className="max-w-full truncate">{sessionHoldReason(wait) ? "On hold" : label}</span>
      {progress && <span> · {progress}</span>}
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
      aria-description={stopped}
      data-tooltip={stopped ?? label}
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
