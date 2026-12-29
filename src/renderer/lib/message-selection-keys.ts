/**
 * Keyboard rules for transcript message selection.
 *
 * A Chat pane handles these keys only when DOM focus is inside that pane, so
 * split panes never react to each other's keys. Within the pane:
 *
 * - ArrowUp selects the previous point where an exchange starts (the newest one when
 *   nothing is selected): a message someone sent, work an agent gave a session, or a
 *   result shown without a question. Replies and reports are skipped. ArrowDown moves to
 *   the next one; past the newest it clears the selection. ArrowDown with nothing selected
 *   is left alone.
 * - Escape clears an existing selection, ahead of the composer's stop/dismiss.
 * - Shift+ArrowUp and Shift+ArrowDown step through the project rail's Recents wherever
 *   the plain arrows would select messages, so editing text keeps its selection keys.
 * - Other keys with Shift, Alt, Ctrl, or Meta, IME composition, and keys another
 *   handler already consumed (such as an app hotkey) are never taken.
 * - In the pane's own composer the arrows are taken only while it is empty, so
 *   caret movement, multi-line editing, and slash/file menus keep their arrows.
 *   Escape is taken there whenever a selection exists.
 * - Any other text field, and widgets that navigate with arrows themselves
 *   (listbox, menu, tabs, radio groups, sliders, grids, trees, resize handles, open inset sheets),
 *   keep every key.
 * - Elsewhere in the pane (transcript content, the focused transcript scroller,
 *   buttons, the parked dictation focus anchor) the keys select messages.
 */
import type { ComposerInputElement } from "./composer-input-element";

export type MessageSelectionKeyAction = "select-previous" | "select-next" | "clear";

const editableSelector = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const arrowWidgetSelector =
  '[role="listbox"], [role="menu"], [role="menubar"], [role="tablist"], [role="radiogroup"], [role="slider"], [role="grid"], [role="tree"], [role="combobox"], [role="spinbutton"], [role="separator"], [data-slot="inset-sheet"], [data-slot="inset-sheet-trigger"][aria-expanded="true"]';

export interface MessageSelectionKeyContext {
  /** The Chat pane root. Keys whose target is outside it, including portals, are ignored. */
  pane: Element;
  /** The pane's composer text input, if mounted. */
  composerInput: ComposerInputElement | null;
  hasSelection: boolean;
}

type NavigationKeyEvent = Pick<
  KeyboardEvent,
  "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing" | "defaultPrevented"
> & { target: EventTarget | null };

/** Shift+ArrowUp (-1) or Shift+ArrowDown (1), regardless of where focus is. */
export function recentStepDirection(event: NavigationKeyEvent): -1 | 1 | undefined {
  if (event.defaultPrevented || event.isComposing) return undefined;
  if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return undefined;
  return event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : undefined;
}

/** The Recents step a key requests from a place where plain arrows select messages. */
export function recentStepKeyAction(
  event: NavigationKeyEvent,
  context: Pick<MessageSelectionKeyContext, "pane" | "composerInput">,
): -1 | 1 | undefined {
  const direction = recentStepDirection(event);
  return direction && arrowsSelectMessages(event.target, context) ? direction : undefined;
}

function arrowsSelectMessages(
  target: EventTarget | null,
  { pane, composerInput }: Pick<MessageSelectionKeyContext, "pane" | "composerInput">,
) {
  if (!(target instanceof Element) || !pane.contains(target)) return false;
  // A nested Chat owns its own keys.
  if (target.closest('[data-slot="chat"]') !== pane) return false;
  if (target === composerInput) return composerInput.value === "";
  return !target.closest(editableSelector) && !target.closest(arrowWidgetSelector);
}

export function messageSelectionKeyAction(
  event: NavigationKeyEvent,
  context: MessageSelectionKeyContext,
): MessageSelectionKeyAction | undefined {
  if (event.defaultPrevented || event.isComposing) return undefined;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined;
  const action =
    event.key === "ArrowUp"
      ? "select-previous"
      : event.key === "ArrowDown" && context.hasSelection
        ? "select-next"
        : event.key === "Escape" && context.hasSelection
          ? "clear"
          : undefined;
  if (!action) return undefined;
  if (action === "clear" && context.composerInput && event.target === context.composerInput)
    return action;
  return arrowsSelectMessages(event.target, context) ? action : undefined;
}
