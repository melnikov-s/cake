import type { MouseEvent } from "react";

/**
 * Selects a tab when the mouse button goes down. A tab strip can lay itself out again before the
 * button comes up, for example while Cake starts. Chromium then sends no click to the tab, because
 * its label was replaced or it moved away from the pointer.
 *
 * `onClick` still serves the keyboard, touch and assistive technology. After a mouse press it runs
 * a second time, so `select` must be idempotent.
 *
 * `reselect` is for a tab that is open already. It runs once, and not for the press that opened it.
 */
export function selectOnPress(select: () => void, reselect = select) {
  return {
    onMouseDown(event: MouseEvent) {
      // Control-click opens the context menu on macOS.
      if (event.button === 0 && !event.ctrlKey) reselect();
    },
    onClick(event: MouseEvent) {
      // Only a click without a press counts no clicks.
      if (event.detail === 0) reselect();
      else select();
    },
  };
}
