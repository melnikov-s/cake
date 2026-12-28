import {
  sessionActivityDotStatus,
  type SessionActivity,
  type SessionWorkActivity,
} from "../lib/session-activity";
import { cn } from "../lib/utils";
import { StatusDot } from "./ui/status-dot";

/** Established session activity language, shared by Project Sessions and the coordinator. */
export function SessionActivityIndicator({
  activity,
  reason,
}: {
  activity: SessionActivity | SessionWorkActivity | undefined;
  /** A more exact tooltip than the activity's own words. */
  reason?: string;
}) {
  const status = activity && sessionActivityDotStatus[activity];
  if (!status) return null;
  const label = sessionActivityLabel(activity);
  return (
    <StatusDot
      status={status}
      className={cn(
        "session-status size-2",
        activity === "blocked" && "ring-2 ring-attention/20",
        activity === "waiting" && "session-status-waiting ring-2 ring-attention/20",
        activity === "running" && "session-status-running",
        (activity === "unread" || activity === "ready") && "ring-2 ring-success/20",
        activity === "unread" && "session-status-unread",
        activity === "ready" && "session-status-ready",
      )}
      role="img"
      aria-hidden={undefined}
      aria-label={label}
      title={reason ?? label}
    />
  );
}

export function sessionActivityLabel(activity: SessionActivity | SessionWorkActivity) {
  switch (activity) {
    case "blocked":
      return "Needs your input";
    case "waiting":
      return "Waiting for your answer";
    case "running":
      return "Running";
    case "background":
      return "Waiting for background work";
    case "queued":
      return "Waiting for queued background work";
    case "unread":
      return "Ready, unread";
    case "ready":
      return "Ready for review";
    case "stopped":
    case "error":
      return undefined;
  }
}
