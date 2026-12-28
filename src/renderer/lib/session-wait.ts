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
    };
