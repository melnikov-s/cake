type Span = { top: number; bottom: number };

/**
 * A page can't read where iOS draws its selection menu. iOS puts it above the selection, or below
 * when there is no room above. These are the room it needs with its margin, and how far the lower
 * selection handle reaches under the text; both are a little generous.
 */
const menu = 64;
const handle = 24;
const gap = 8;

/** The top for Cake's actions: just below the selected text, clear of the iOS menu and handles. */
export function touchSelectionActionTop({
  selection,
  visible,
  height,
  menuBelow,
}: {
  selection: Span;
  /** What the person can see: without the keyboard, browser bars and home indicator. */
  visible: Span;
  height: number;
  /** iOS may choose below even with room above. */
  menuBelow: boolean;
}) {
  const highest = visible.top + gap;
  const lowest = visible.bottom - gap - height;
  if (!menuBelow && selection.top - visible.top >= menu) {
    const below = selection.bottom + handle;
    if (below <= lowest) return below;
    const aboveMenu = selection.top - menu - gap - height;
    return selection.bottom <= visible.bottom && aboveMenu >= highest ? aboveMenu : lowest;
  }
  const belowMenu = selection.bottom + handle + menu;
  if (belowMenu <= lowest) return Math.max(highest, belowMenu);
  // The menu takes the last room under the text, or without that room lies over its middle.
  return selection.bottom + menu <= visible.bottom ? highest : lowest;
}
