export const isTextField = (element: Element | null) =>
  Boolean(element?.matches('input, textarea, [contenteditable]:not([contenteditable="false"])'));
