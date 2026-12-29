import type { MergeQueue } from "../contracts/worktrees/auto-merge";

/** What a batch still waits for before it can start, also once its timer is up. */
export const missingSessionsLabel = (missing: number) =>
  `Waiting for ${missing} more ${missing === 1 ? "session" : "sessions"}`;

/** When a batch starts, to follow "starts". */
export const batchStartLabel = ({ triggerSessions }: MergeQueue, left: string) =>
  triggerSessions === undefined ? `in ${left}` : `at ${triggerSessions} sessions or in ${left}`;
