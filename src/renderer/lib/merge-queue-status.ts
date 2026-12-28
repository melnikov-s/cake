import { useEffect, useState } from "react";
import type { MergeQueue } from "../../contracts/worktrees/auto-merge";

export type MergeQueueActivity = NonNullable<MergeQueue["activity"]>;

/** What a running batch does. The queue and the rows of its sessions use the same words. */
export const mergeQueueActivityLabels = {
  combining: "Combining",
  checking: "Checking",
  searching: "Checking",
  merging: "Merging",
} satisfies Record<MergeQueueActivity, string>;

/** Minutes left, rounded up. It renders again only when that number changes. */
export function useMinutesUntil(time: number | undefined) {
  const [, setTick] = useState(0);
  const left = time === undefined ? undefined : Math.max(0, time - Date.now());
  useEffect(() => {
    if (!left) return;
    const timer = window.setTimeout(() => setTick((tick) => tick + 1), left % 60_000 || 60_000);
    return () => window.clearTimeout(timer);
  });
  return left === undefined ? undefined : Math.ceil(left / 60_000);
}
