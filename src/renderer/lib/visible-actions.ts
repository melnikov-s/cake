/** Room for the More button and the gap before it. */
const MORE_WIDTH = 32;
const GAP = 4;

/** Which actions fit in a toolbar. Prominent ones stay longest, then the first ones. */
export function visibleActions<
  Action extends { readonly id: string; readonly prominent?: boolean },
>(actions: readonly Action[], widths: readonly number[], available: number): ReadonlySet<string> {
  const needed = widths.reduce((sum, width) => sum + width + GAP, -GAP);
  // Without a size the toolbar is not shown yet.
  if (!available || needed <= available) return new Set(actions.map(({ id }) => id));
  const visible = new Set<string>();
  let left = available - MORE_WIDTH;
  const candidates = actions.map((action, index) => ({ ...action, width: widths[index]! + GAP }));
  for (const { id, width } of [
    ...candidates.filter(({ prominent }) => prominent),
    ...candidates.filter(({ prominent }) => !prominent),
  ]) {
    if (width > left) break;
    visible.add(id);
    left -= width;
  }
  return visible;
}
