import type { Locator, Page } from "@playwright/test";

/**
 * An Apple Pencil held above the screen of an iPad. No Playwright engine has one, so this sends
 * what WebKit's WKMouseInteraction and EventHandler send while it hovers: each mouse event with
 * its pointer event before it, `pointerType: "pen"`, no button and no pressure. It doesn't change
 * `:hover`, and the page matches no hover media query, as on an iPad.
 */
export function pencil(page: Page) {
  const move = (to?: { x: number; y: number }) =>
    page.evaluate((point) => {
      const held = window as Window & { underPencil?: Element | null };
      const last = held.underPencil?.isConnected ? held.underPencil : null;
      const next = point ? document.elementFromPoint(point.x, point.y) : null;
      held.underPencil = next;
      const send = (target: Element, type: string, relatedTarget: Element | null) => {
        const bubbles = !/enter|leave/.test(type);
        const at = { bubbles, cancelable: bubbles, composed: true, relatedTarget };
        const place = { ...at, clientX: point?.x ?? -1, clientY: point?.y ?? -1 };
        const pen = { pointerType: "pen", pointerId: 2, isPrimary: true, button: -1, pressure: 0 };
        target.dispatchEvent(new PointerEvent(`pointer${type}`, { ...place, ...pen }));
        target.dispatchEvent(new MouseEvent(`mouse${type}`, place));
      };
      const chain = (element: Element | null) => {
        const elements: Element[] = [];
        for (let node = element; node; node = node.parentElement) elements.push(node);
        return elements;
      };
      if (last !== next) {
        if (last) {
          send(last, "out", next);
          for (const left of chain(last)) if (!left.contains(next)) send(left, "leave", next);
        }
        if (next) {
          send(next, "over", last);
          for (const entered of chain(next).reverse())
            if (!entered.contains(last)) send(entered, "enter", last);
        }
      }
      if (next) send(next, "move", null);
    }, to);
  return {
    async hover(target: Locator) {
      const box = (await target.boundingBox())!;
      await move({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    },
    /** Out of the range in which the screen notices it. */
    lift: () => move(),
  };
}
