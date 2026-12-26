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
  docked,
  height,
  menuBelow,
}: {
  selection: Span;
  /** What the person can see: without the keyboard, browser bars and home indicator. */
  visible: Span;
  /**
   * The top of a composer or other controls under the text. The actions never cover them, because
   * a near miss would press one; the iOS menu can.
   */
  docked: number;
  height: number;
  /** iOS may choose below even with room above. */
  menuBelow: boolean;
}) {
  const end = Math.min(docked, visible.bottom);
  const highest = visible.top + gap;
  const lowest = end - gap - height;
  const menuMayBeBelow = menuBelow || selection.top - visible.top < menu;
  const below = selection.bottom + handle + (menuMayBeBelow ? menu : 0);
  if (below <= lowest) return Math.max(highest, below);
  const aboveMenu = selection.top - menu - gap - height;
  // With the end out of view, the lowest place is nearer, unless the menu is there.
  if (aboveMenu >= highest && (selection.bottom <= end || selection.top > lowest))
    return Math.min(aboveMenu, lowest);
  // The menu goes under the end of the text, over the lowest place.
  const menuFitsBelow = menuMayBeBelow && selection.bottom + menu <= visible.bottom;
  return menuFitsBelow && selection.bottom < lowest + height ? highest : lowest;
}
