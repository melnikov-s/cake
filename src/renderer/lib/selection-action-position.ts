type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
type Size = Pick<DOMRect, "width" | "height">;

/** Prefer the focus end; flip around the entire selection rather than covering the adjacent line. */
export function selectionActionPosition(
  bounds: Box,
  end: Box,
  backwards: boolean,
  pill: Size,
  viewport: Size,
) {
  const gap = 8;
  const maxLeft = viewport.width - pill.width - gap;
  const maxTop = viewport.height - pill.height - gap;
  const x = backwards ? end.left : end.right;
  const left = Math.max(gap, Math.min(x - pill.width / 2, maxLeft));
  const above = bounds.top - gap - pill.height;
  const below = bounds.bottom + gap;
  if (backwards && above >= gap) return { left, top: above };
  if (below <= maxTop) return { left, top: below };
  if (above >= gap) return { left, top: above };
  // A viewport-spanning selection can leave only a side margin free.
  const right = bounds.right + gap;
  return {
    left: right <= maxLeft ? right : Math.max(gap, bounds.left - gap - pill.width),
    top: Math.max(gap, Math.min(end.top, maxTop)),
  };
}
