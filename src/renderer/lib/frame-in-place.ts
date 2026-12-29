/**
 * Moving an iframe in the document reloads it, and its unsaved work is gone. Browsers without
 * `Element.moveBefore`, such as Safari, show it in a full-screen surface without moving it: the
 * element is laid out over the place the surface has for it, and the surface has a hole there. The
 * surface stays above it, so menus, drawers and dialogs keep covering it as they do anywhere else.
 */
const shown = new Map<HTMLElement, HTMLElement>();

/** Also true for what a surface shows in place, which is elsewhere in the document. */
export const surfaceContains = (surface: Element, node: Node) =>
  surface.contains(node) ||
  [...shown].some(([element, place]) => element.contains(node) && surface.contains(place));

const stop = (event: Event) => event.stopPropagation();

/** Returns what puts the element back. */
export function showInPlace(element: HTMLElement, place: HTMLElement): () => void {
  const surface = place.closest<HTMLElement>('[data-slot="fullscreen-surface"]');
  const ancestors: HTMLElement[] = [];
  for (
    let ancestor = element.parentElement;
    ancestor && !ancestor.contains(place);
    ancestor = ancestor.parentElement
  )
    ancestors.push(ancestor);
  for (const ancestor of ancestors) ancestor.dataset.framePath = "";
  // What this branch shows otherwise is behind the surface and would be seen through the hole.
  const branch = ancestors.at(-1);
  if (branch) branch.dataset.framePath = "branch";
  element.dataset.shownInPlace = "";
  shown.set(element, place);
  // Scrolling a widget in the surface is not reading the conversation it is in.
  element.addEventListener("transcript-reader-input", stop);

  const layout = () => {
    const { left, top, right, bottom, width, height } = place.getBoundingClientRect();
    Object.assign(element.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    if (!surface) return;
    const outer = surface.getBoundingClientRect();
    const [x1, x2] = [left - outer.left, right - outer.left];
    const [y1, y2] = [top - outer.top, bottom - outer.top];
    surface.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1}px ${y1}px, ${x2}px ${y1}px, ${x2}px ${y2}px, ${x1}px ${y2}px, ${x1}px ${y1}px)`;
  };
  layout();
  const observer = new ResizeObserver(layout);
  observer.observe(place);
  if (surface) observer.observe(surface);
  window.addEventListener("resize", layout);

  return () => {
    observer.disconnect();
    window.removeEventListener("resize", layout);
    element.removeEventListener("transcript-reader-input", stop);
    shown.delete(element);
    delete element.dataset.shownInPlace;
    for (const ancestor of ancestors) delete ancestor.dataset.framePath;
    for (const property of ["left", "top", "width", "height"])
      element.style.removeProperty(property);
    surface?.style.removeProperty("clip-path");
  };
}
