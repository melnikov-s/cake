import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

// A conversation's title covers the top of its transcript.
const clearance = { top: 64, bottom: 12 };

function scrollerOf(element: Element | null) {
  for (let at = element; at; at = at.parentElement)
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY))
      return at;
  return undefined;
}

/**
 * Holds a touch surface at the bottom of what the person can see: above the keyboard, the browser's
 * bars and the home indicator.
 */
export function BottomDock({
  children,
  className,
  keepVisible,
}: {
  children: ReactNode;
  className?: string;
  /** Content the surface is about, scrolled clear of it when it opens and as the keyboard moves. */
  keepVisible?(): Range | Element | undefined;
}) {
  const dock = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const target = useRef(keepVisible);
  target.current = keepVisible;
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    let frame = 0;
    const reveal = () => {
      const shown = target.current?.();
      if (!shown || !surface.current) return;
      const scroller = scrollerOf(
        shown instanceof Element ? shown : shown.commonAncestorContainer.parentElement,
      );
      if (!scroller) return;
      const { top, bottom } = shown.getBoundingClientRect();
      const above = top - scroller.getBoundingClientRect().top - clearance.top;
      const below = bottom + clearance.bottom - surface.current.getBoundingClientRect().top;
      // Text taller than the space shows its start.
      if (above < 0 || below > 0) scroller.scrollTop += Math.min(above, Math.max(0, below));
    };
    const place = () => {
      if (viewport && dock.current) {
        // Follows the visual viewport like the app's shell does; `inset: 0` and `dvh` don't.
        const { offsetLeft, offsetTop, width, height } = viewport;
        const below = Math.max(0, window.innerHeight - offsetTop - height);
        Object.assign(dock.current.style, {
          left: `${offsetLeft}px`,
          top: `${offsetTop}px`,
          width: `${width}px`,
          height: `${height}px`,
        });
        // The keyboard covers the home indicator.
        dock.current.style.setProperty("--below", `${below}px`);
      }
      // The next frame applies the new height to a transcript, which may then scroll to its end, or
      // loses its header row and corrects its position some frames later.
      cancelAnimationFrame(frame);
      const settled = performance.now() + 300;
      const follow = () => {
        reveal();
        if (performance.now() < settled) frame = requestAnimationFrame(follow);
      };
      frame = requestAnimationFrame(() => (frame = requestAnimationFrame(follow)));
    };
    const shown = target.current?.();
    // A transcript that follows new output would scroll back to its end.
    (shown instanceof Range ? shown.startContainer : shown)?.dispatchEvent(
      new CustomEvent("transcript-reader-input", { bubbles: true, detail: -1 }),
    );
    place();
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, []);
  return createPortal(
    <div
      ref={dock}
      data-slot="bottom-dock"
      className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-end pt-2 pr-[calc(0.5rem+env(safe-area-inset-right,0px))] pb-[calc(0.5rem+max(0px,env(safe-area-inset-bottom,0px)-var(--below,0px)))] pl-[calc(0.5rem+env(safe-area-inset-left,0px))]"
    >
      <div ref={surface} className={cn("pointer-events-auto min-h-0 w-full max-w-md", className)}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
