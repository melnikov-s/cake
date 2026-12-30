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
      /** Its work is in the target, and Cake closes the session. */
      readonly merged?: true;
      /** When its batch may start, in epoch milliseconds. */
      readonly startsAt?: number;
      readonly workingSessions?: number;
      /** It keeps its place, and no batch takes it until somebody releases it. */
      readonly held?: true;
      readonly holdReason?: string;
      /** Why nothing merges now. It names the merge queue in full. */
      readonly stopped?: string;
      /** It goes on by itself, once somebody has repaired the target branch. */
      readonly paused?: true;
    }
  | {
      /** Another session. Cake wakes it once that one's work merges. */
      readonly for: "session";
      readonly title: string;
    }
  | {
      /** Its Project Chat, which holds the finished work back. */
      readonly for: "project-chat";
      readonly reason: string;
    };

export type MergeQueueWait = Extract<SessionWait, { for: "merge-queue" }>;

export function sessionHoldReason(wait: SessionWait) {
  if (wait.for === "project-chat") return wait.reason;
  if (wait.for === "merge-queue" && !wait.merged && !wait.stopped) return wait.holdReason;
  return undefined;
}

/** Always with the reason: only that tells the user that nothing is asked of them. */
export const landingHoldLabel = (reason: string) => `On hold: ${reason}`;

export const mergeWaitLabel = (title: string) => `Waiting for ${title}`;

/**
 * The queue is named in every state, because "Checking" alone does not say what is checked. In the
 * narrowest list there is no room for "Merge queue stopped".
 */
export function sessionWaitLabel(wait: SessionWait) {
  if (wait.for === "user") return "Waiting on you";
  if (wait.for === "session") return mergeWaitLabel(wait.title);
  if (wait.for === "project-chat") return landingHoldLabel(wait.reason);
  if (wait.merged) return "Merged";
  if (wait.stopped) return wait.paused ? "Queue paused" : "Queue stopped";
  if (wait.holdReason !== undefined) return landingHoldLabel(wait.holdReason);
  return wait.held ? "Held in queue" : "In merge queue";
}
