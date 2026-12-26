/** The element that scrolls this one vertically, for content shown in several containers. */
export function closestScroller(element: Element | null): HTMLElement | null {
  for (let node = element?.parentElement; node; node = node.parentElement)
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) return node;
  return null;
}
