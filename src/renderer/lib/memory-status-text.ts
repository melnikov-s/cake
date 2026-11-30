import type {
  MemoryNodeState,
  MemoryRetry,
  MemoryStatusReason,
  MemoryStatusRun,
} from "../../contracts/cake-chats/memory-status";
import type { CakeChatContextStatus } from "../../contracts/cake-chats/context-policy";

export const memoryReasonLabel: Record<MemoryStatusReason, string> = {
  configuration: "Model setup problem",
  "invalid-request": "Request rejected (Cake bug)",
  authentication: "Not signed in to the provider",
  transient: "Provider temporarily unavailable",
  "empty-summary": "Empty reply",
  "tool-output": "Called a tool instead of summarizing",
  "output-limit": "Hit the output limit",
  "completion-failed": "Model call failed",
  "completion-skipped": "Older history kept as excerpt",
  "missing-original": "Original message missing",
  "degraded-source": "Built from an excerpt below",
  unrecorded: "Reason not recorded",
};

export const memoryStateLabel: Record<MemoryNodeState | MemoryStatusRun["state"], string> = {
  healthy: "Summarized",
  pending: "Pending",
  failed: "Failed",
  degraded: "Excerpt only",
  uncovered: "Not indexed",
};

export const memoryStateBadge = {
  healthy: "default",
  pending: "outline",
  failed: "destructive",
  degraded: "warning",
  uncovered: "outline",
} as const satisfies Record<MemoryNodeState | MemoryStatusRun["state"], string>;

export function memoryRetryText(
  retry: MemoryRetry,
  state?: MemoryStatusRun["state"] | MemoryNodeState,
) {
  switch (retry) {
    case "never":
      return "Never retried automatically. Fix all rebuilds it.";
    case "impossible":
      return "Cannot be retried: the original message is gone.";
    case "manual":
      return "Waits for Retry on the paused-chat banner.";
    case "running":
      return "In the memory pass running now.";
    case "next-pass":
      return state === "uncovered"
        ? "Indexed in the next memory pass, after the next reply."
        : "Retried in the next memory pass, after the next reply.";
  }
}

/** Why the last memory rewrite ran, in words a user can act on. */
export const summaryReasonText: Record<
  NonNullable<CakeChatContextStatus["lastSummary"]>["reason"],
  [string, string]
> = {
  limit: ["Context limit", "The next message would not fit the context limit."],
  "cache-cold": [
    "Prompt cache expired",
    "The provider's prompt cache had likely expired, so resending the full history would cost the same as rebuilding it from memory.",
  ],
  "cache-unknown": [
    "Cache may have expired",
    "5–10 minutes had passed since the last request, or the model or instructions changed, so Cake could not tell whether the provider still cached this chat. It rebuilt the context from memory rather than resend the full history uncached.",
  ],
  overflow: ["Provider overflow", "The provider rejected the request as too long."],
  manual: ["Manual", "You chose Compact now."],
};

export function formatMemoryTime(at: number, now: number) {
  const seconds = Math.max(0, Math.round((now - at) / 1_000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { dateStyle: "short" });
}

export const formatMemoryDate = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "medium" });

export const originalsRange = (run: { fromEntryId?: number; throughEntryId?: number }) =>
  run.fromEntryId === undefined
    ? undefined
    : run.fromEntryId === run.throughEntryId
      ? `original ${run.fromEntryId}`
      : `originals ${run.fromEntryId}..${run.throughEntryId}`;
