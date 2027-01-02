/**
 * Whether no control has focus. It falls back to the body when its control is removed, and a chat
 * pane holds it while the chat loads, until there is a composer to take it.
 */
export function focusIsFree() {
  const focused = document.activeElement;
  return focused === null || focused === document.body || focused.matches('[data-slot="chat"]');
}
