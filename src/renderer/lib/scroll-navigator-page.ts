export function scrollNavigatorPageStart(
  current: number,
  count: number,
  capacity: number,
  previous?: number,
): number {
  if (!capacity) return 0;
  const lastStart = Math.max(0, count - capacity);
  // Fill the final page from its predecessors. In the overlap, keep the page
  // the reader is already on until the active stop leaves it in either direction.
  if (
    previous !== undefined &&
    previous <= lastStart &&
    (previous % capacity === 0 || previous === lastStart) &&
    current >= previous &&
    current < previous + capacity
  )
    return previous;

  return Math.min(Math.floor(current / capacity) * capacity, lastStart);
}
