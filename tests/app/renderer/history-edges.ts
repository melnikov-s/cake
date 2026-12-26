import { act, fireEvent } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

type Side = "earlier" | "newer";

/**
 * Stands in for the browser's layout of the ends of the loaded messages; jsdom has none.
 * `screensAway` says how far an end is from the viewport. Real positions, and the reading
 * position across pages, are verified in Electron.
 */
export function installHistoryEdges(
  screensAway: (side: Side, scroller: HTMLElement) => number = () => Infinity,
) {
  let measure = screensAway;
  const screen = 1000;
  // Tailwind's classes have no rules in jsdom, and a list finds its scroller by computed style.
  const styles = document.head.appendChild(document.createElement("style"));
  styles.textContent = ".overflow-auto, .overflow-y-auto { overflow-y: auto }";
  const observers = new Set<{ notify(): void }>();
  const scrollerOf = (node: Element) =>
    node.closest<HTMLElement>(".transcript, .overflow-auto, .overflow-y-auto")!;
  const away = (node: Element) => measure(node.getAttribute("data-side") as Side, scrollerOf(node));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private node: Element | undefined;
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(node: Element) {
        this.node = node;
        observers.add(this);
        queueMicrotask(() => this.notify());
      }
      disconnect() {
        observers.delete(this);
      }
      notify() {
        if (this.node && observers.has(this))
          this.callback([{ isIntersecting: away(this.node) <= 1 }]);
      }
    },
  );
  const rect = HTMLDivElement.prototype.getBoundingClientRect;
  HTMLDivElement.prototype.getBoundingClientRect = function (this: HTMLDivElement) {
    if (this.dataset.slot === "history-edge") {
      const { top, bottom } = scrollerOf(this).getBoundingClientRect();
      const distance = away(this) * scrollerOf(this).clientHeight;
      return this.dataset.side === "earlier"
        ? new DOMRect(0, top - distance, 0, 0)
        : new DOMRect(0, bottom + distance, 0, 0);
    }
    // The list gives its rows a height; its content is as tall as they are.
    if (this.parentElement?.matches(".transcript"))
      return new DOMRect(
        0,
        0,
        0,
        Array.from(this.children, (child) =>
          child instanceof HTMLElement ? Number.parseFloat(child.style.height) || 0 : 0,
        ).reduce((total, height) => total + height, 0),
      );
    return rect.call(this);
  };
  // Lists outside the transcript have no layout to stand in for their size.
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight")!;
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches(".overflow-auto, .overflow-y-auto") &&
        this.querySelector('[data-slot="history-edge"]')
        ? screen
        : height.get!.call(this);
    },
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    styles.remove();
    HTMLDivElement.prototype.getBoundingClientRect = rect;
    Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
  });
  const settle = () =>
    act(async () => {
      // A browser reports the list's own opening scroll, which ends its placement.
      for (const transcript of document.querySelectorAll(".transcript"))
        fireEvent.scroll(transcript);
      for (const observer of observers) observer.notify();
      for (let frame = 0; frame < 4; frame++)
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  return {
    /** Lets layout and any page it asks for settle. */
    settle,
    /** The reader scrolls to one end, and stays only until its next page is requested. */
    async reach(side: Side) {
      const before = measure;
      let asked = false;
      measure = (edge, scroller) => (edge === side && !asked ? 0 : before(edge, scroller));
      const { requestAnimationFrame: frame } = globalThis;
      await act(async () => {
        for (const observer of observers) observer.notify();
        for (let n = 0; n < 2; n++) await new Promise((resolve) => frame(resolve));
        asked = true;
      });
      measure = before;
      await settle();
    },
    /** From now on, this is how far the ends are. */
    layout(next: typeof measure) {
      measure = next;
      return settle();
    },
  };
}
