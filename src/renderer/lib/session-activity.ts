import {
  TURN_INTERRUPTED_NOTICE_TITLE,
  TURN_STOPPED_NOTICE_TITLE,
} from "../../contracts/conversations/turn-stop";

/**
 * `blocked` recovery needs input; `stopped` is a deliberate cancellation; `background` is a task
 * between turns that goes on in a command or agent the last one started, and `queued` is one where
 * all of that still waits for its turn.
 */
export type SessionActivity =
  | "waiting"
  | "running"
  | "background"
  | "queued"
  | "blocked"
  | "unread"
  | "stopped";

/** Work diagnostics and readiness are independent of navigation badges and read state. */
export type SessionWorkActivity = Exclude<SessionActivity, "unread"> | "ready" | "error";

/** Gray only says that nothing runs yet. */
export const sessionActivityDotStatus = {
  waiting: "attention",
  blocked: "attention",
  running: "running",
  background: "accent",
  queued: "pending",
  unread: "success",
  ready: "success",
  error: undefined,
  stopped: undefined,
} as const satisfies Record<SessionActivity | SessionWorkActivity, string | undefined>;

/** Interpret a settlement without turning failures into navigation activity. */
export function settledSessionActivity(
  outcome: "complete" | "failed" | "aborted" | undefined,
  parts: readonly {
    kind: string;
    role?: string;
    status?: string;
    tone?: string;
    title?: string;
  }[],
): "unread" | "error" | "stopped" {
  if (outcome === "failed") return "error";
  if (outcome === "complete") return "unread";
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    if ((part.kind === "text" && part.role === "user") || part.kind === "skill") break;
    if (part.kind === "text" && part.role === "assistant") {
      if (part.status === "error") return "error";
      // A later returned answer supersedes failures from a hidden continuation
      // or retry, even when there is no new visible user message.
      if (part.status === "complete") break;
    }
    if (part.kind === "notice" && part.tone === "error" && part.title === "Model request failed")
      return "error";
    if (part.kind === "notice" && part.tone === "info") {
      if (part.title === TURN_STOPPED_NOTICE_TITLE) return "stopped";
      if (part.title === TURN_INTERRUPTED_NOTICE_TITLE) return "error";
    }
  }
  // An unattributed abort is an interruption, not a successful response or deliberate stop.
  return outcome === "aborted" ? "error" : "unread";
}

/** Inherit work only; a parent's own unread/attention/outcome keeps its display precedence. */
export function sessionActivityWithInheritedWorking(
  own: SessionActivity | undefined,
  working: boolean,
): SessionActivity | undefined {
  return own ?? (working ? "running" : undefined);
}

const hiddenActivityPrecedence: readonly SessionActivity[] = [
  "waiting",
  "blocked",
  "unread",
  "running",
  "background",
  "queued",
];

/** A collapsed group surfaces its most urgent hidden row: attention, then unread, then work. */
export function mostUrgentSessionActivity(
  activities: Iterable<SessionActivity | undefined>,
): SessionActivity | undefined {
  let best = hiddenActivityPrecedence.length;
  for (const activity of activities) {
    const rank = activity ? hiddenActivityPrecedence.indexOf(activity) : -1;
    if (rank >= 0 && rank < best) best = rank;
  }
  return hiddenActivityPrecedence[best];
}

/** The task goes on in what its last turn left behind, whether that runs or waits. */
export const isBackgroundActivity = (activity: SessionActivity | SessionWorkActivity | undefined) =>
  activity === "background" || activity === "queued";

/** Waiting sessions still own an active turn, and a task in the background is unfinished. */
export function isActiveSessionActivity(
  activity: SessionActivity | SessionWorkActivity | undefined,
) {
  return activity === "waiting" || activity === "running" || isBackgroundActivity(activity);
}
