/** Visits kept for Back and Forward. Older ones only made every window-state save larger. */
const NAVIGATION_HISTORY_LIMIT = 200;

/** Drops the oldest visits past the limit, keeping entries on both sides of the cursor. */
export function boundNavigationHistory<T>(entries: readonly T[], cursor: number) {
  const excess = entries.length - NAVIGATION_HISTORY_LIMIT;
  if (excess <= 0) return { entries, cursor };
  const start = Math.max(0, Math.min(excess, cursor - NAVIGATION_HISTORY_LIMIT / 2));
  return {
    entries: entries.slice(start, start + NAVIGATION_HISTORY_LIMIT),
    cursor: cursor - start,
  };
}
