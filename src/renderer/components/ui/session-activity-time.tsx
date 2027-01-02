import { useEffect, useState } from "react";
import {
  isActiveSessionActivity,
  isBackgroundActivity,
  type SessionActivity,
} from "../../lib/session-activity";
import { cn } from "../../lib/utils";
import { formatElapsed } from "./loading-state";
import { describedTooltip } from "./tooltip";

/** Only this small time leaf ticks; the list and row never subscribe to a seconds clock. */
export function SessionActivityTime({
  modifiedAt,
  workingStartedAt,
  activity,
  childrenWorking = false,
  activityTime,
  focusMode,
}: {
  modifiedAt: string;
  workingStartedAt?: number;
  activity?: SessionActivity;
  childrenWorking?: boolean;
  activityTime: string;
  focusMode: boolean;
}) {
  const working = isActiveSessionActivity(activity);
  const verb = isBackgroundActivity(activity) ? "Waiting" : "Working";
  const startedAt =
    working && !childrenWorking && Number.isFinite(workingStartedAt) ? workingStartedAt : undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return (
    <time
      className={cn(
        "session-time truncate text-xs tabular-nums text-muted-foreground",
        focusMode && "text-xs",
      )}
      dateTime={
        working
          ? startedAt === undefined
            ? undefined
            : new Date(startedAt).toISOString()
          : modifiedAt
      }
      {...describedTooltip(working ? undefined : new Date(modifiedAt).toLocaleString())}
    >
      {working
        ? childrenWorking
          ? "Children are working"
          : startedAt === undefined
            ? verb
            : `${verb} ${formatElapsed(now - startedAt)}`
        : activityTime}
    </time>
  );
}
