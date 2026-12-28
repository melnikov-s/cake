import type { MergeQueueActivity } from "./merge-queue-status";

/** What a session that needs nothing from its own agent waits for. */
export type SessionWait =
  | {
      readonly for: "user";
      /** How it counts beside other sessions; both are attention. */
      readonly activity: "waiting" | "blocked";
      /** Absent when the activity already says it. */
      readonly reason?: string;
    }
  | {
      readonly for: "merge-queue";
      /** What its batch does, once that runs. */
      readonly activity?: MergeQueueActivity;
      /** When its batch may start, in epoch milliseconds. */
      readonly startsAt?: number;
      /** It keeps its place, and no batch takes it until somebody releases it. */
      readonly held?: true;
      /** Why nothing merges now. It names the merge queue in full. */
      readonly stopped?: string;
    };

/**
 * The queue is named in every state, because "Checking" alone does not say what is checked. In the
 * narrowest list there is no room for "Merge queue stopped".
 */
export function sessionWaitLabel(wait: SessionWait) {
  if (wait.for === "user") return "Waiting on you";
  if (wait.stopped) return "Queue stopped";
  return wait.held ? "Held in queue" : "In merge queue";
}
