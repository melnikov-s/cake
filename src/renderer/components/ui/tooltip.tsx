import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Hover/focus delay before the tooltip appears; far snappier than native titles. */
const TOOLTIP_DELAY_MS = 120;

/** Hides the tooltip on screen. The pointer can rest on one button while another has the keyboard focus. */
let hideVisible: (() => void) | undefined;

export function useTooltip(enabled = true) {
  const timer = useRef<number | undefined>(undefined);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const clear = useCallback(() => {
    window.clearTimeout(timer.current);
    cleanup.current?.();
    cleanup.current = undefined;
  }, []);
  const hide = useCallback(() => {
    clear();
    setAnchor(null);
  }, [clear]);

  const show = (target: HTMLElement) => {
    // One hook can serve a row of triggers. Between them an open tooltip moves without a delay.
    const moves = anchor !== null && anchor !== target;
    hide();
    if (!enabled || !target.isConnected) return;

    // A fixed portal can outlive hover when its trigger moves or disappears.
    // Watch only while this tooltip is pending/visible, not for every icon button.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const onScroll = ({ target: scrolled }: Event) => {
      // Scrolling something beside the trigger, such as a streaming chat, doesn't move it.
      if (!(scrolled instanceof Node) || scrolled.contains(target)) hide();
    };
    const observer = new MutationObserver(() => {
      if (!target.isConnected) hide();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    document.addEventListener("keydown", onKeyDown, true);
    cleanup.current = () => {
      if (hideVisible === hide) hideVisible = undefined;
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
      document.removeEventListener("keydown", onKeyDown, true);
    };
    const reveal = () => {
      if (!target.isConnected) return hide();
      hideVisible?.();
      hideVisible = hide;
      setAnchor(target);
    };
    if (moves) reveal();
    else timer.current = window.setTimeout(reveal, TOOLTIP_DELAY_MS);
  };

  useLayoutEffect(() => {
    if (!enabled) hide();
  }, [enabled, hide]);
  useEffect(() => clear, [clear]);

  return { anchor, hide, show };
}

/** Fixed-position tooltip bubble clamped to the viewport, flipping when cramped. */
export function TooltipBubble({
  label,
  anchor,
  placement = "below",
  wrap = false,
  className,
}: {
  label: ReactNode;
  anchor: HTMLElement;
  placement?: "above" | "below" | "left";
  wrap?: boolean;
  className?: string;
}) {
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number }>();

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    const rect = anchor.getBoundingClientRect();
    if (!bubble) return;
    if (placement === "left") {
      const middle = rect.top + rect.height / 2 - bubble.offsetHeight / 2;
      const before = rect.left - bubble.offsetWidth - 6;
      setPosition({
        top: Math.max(8, Math.min(middle, window.innerHeight - bubble.offsetHeight - 8)),
        left: before >= 8 ? before : rect.right + 6,
      });
      return;
    }
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - bubble.offsetWidth / 2),
      window.innerWidth - bubble.offsetWidth - 8,
    );
    const below = rect.bottom + 6;
    const above = rect.top - bubble.offsetHeight - 6;
    const top =
      placement === "above"
        ? above >= 8
          ? above
          : below
        : below + bubble.offsetHeight > window.innerHeight - 8
          ? above
          : below;
    setPosition({ top, left });
    // A live label can change the bubble's size while it is open.
  }, [anchor, placement, label]);

  return createPortal(
    <span
      ref={bubbleRef}
      role="tooltip"
      className={cn(
        // A fixed width, or the place of the last trigger limits the next label.
        "pointer-events-none fixed z-[1000] w-max max-w-[280px] overflow-hidden rounded-md border border-border/80 bg-popover/95 px-2 py-1 text-xs font-medium leading-tight text-popover-foreground shadow-md backdrop-blur-md select-none",
        wrap ? "whitespace-normal" : "truncate whitespace-nowrap",
        className,
      )}
      style={position ? { top: position.top, left: position.left } : { visibility: "hidden" }}
    >
      {label}
    </span>,
    document.body,
  );
}
