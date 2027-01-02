import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Hover/focus delay before the tooltip appears; far snappier than native titles. */
const TOOLTIP_DELAY_MS = 120;

interface OpenTooltip {
  target: HTMLElement;
  hide(): void;
}
/** On screen. The pointer can rest on one button while another has the keyboard focus. */
let visible: OpenTooltip | undefined;
/** Waiting for its delay. */
let pending: OpenTooltip | undefined;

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
    const own = { target, hide };
    cleanup.current = () => {
      if (visible === own) visible = undefined;
      if (pending === own) pending = undefined;
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
      document.removeEventListener("keydown", onKeyDown, true);
    };
    const reveal = () => {
      if (!target.isConnected) return hide();
      if (pending === own) pending = undefined;
      visible?.hide();
      visible = own;
      setAnchor(target);
    };
    // Of two triggers inside each other, the last to report wins.
    pending?.hide();
    pending = own;
    if (moves) reveal();
    else timer.current = window.setTimeout(reveal, TOOLTIP_DELAY_MS);
  };

  useLayoutEffect(() => {
    if (!enabled) hide();
  }, [enabled, hide]);
  useEffect(() => clear, [clear]);

  return { anchor, hide, show };
}

/**
 * For a tooltip that says something that neither the text nor the accessible name does. Otherwise
 * `data-tooltip` alone is enough, and a description would be announced twice.
 */
export const describedTooltip = (text: string | undefined) => ({
  "data-tooltip": text,
  "aria-description": text || undefined,
});

const triggerSelector = "[data-tooltip], [title]:not(iframe)";

/**
 * Libraries and the HTML that agents write can still bring a native tooltip. It becomes a shared one
 * as soon as something points at it. Cake's own components can't use this: React would write a
 * changed `title` back beside the shared tooltip.
 */
function adoptNativeTooltip(element: HTMLElement) {
  const title = element.getAttribute("title");
  if (title === null) return;
  element.removeAttribute("title");
  element.dataset.tooltip = title;
  const named = element.hasAttribute("aria-label") || element.hasAttribute("alt");
  const attribute = named || element.textContent?.trim() ? "aria-description" : "aria-label";
  if (title && !element.hasAttribute(attribute)) element.setAttribute(attribute, title);
}

const words = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

function isCut(element: HTMLElement) {
  return (
    (element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight) &&
    getComputedStyle(element).overflow !== "visible"
  );
}

/** The tooltip of a trigger, unless the trigger already shows exactly these words in full. */
function tooltipText(trigger: HTMLElement) {
  const text = trigger.dataset.tooltip;
  if (!text) return undefined;
  let element: HTMLElement | null | undefined = [
    trigger,
    ...trigger.querySelectorAll<HTMLElement>("*"),
  ].findLast((candidate) => words(candidate.textContent) === words(text));
  if (!element) return text;
  for (; element && trigger.contains(element); element = element.parentElement)
    if (isCut(element)) return text;
  return undefined;
}

/**
 * Shows `data-tooltip` of any element under a mouse or an Apple Pencil, or with the keyboard focus.
 * One per window: a row costs an attribute, and its text is measured only once it is pointed at.
 */
export function TooltipLayer() {
  const { anchor, hide, show } = useTooltip();
  const [text, setText] = useState<string>();
  const latest = useRef({ anchor, hide, show });
  latest.current = { anchor, hide, show };

  useEffect(() => {
    // The nearest trigger or control, so that going back from a button to its row counts as a move.
    let pointed: Element | null = null;
    let usesKeyboard = false;
    const reveal = (target: Element) => {
      const trigger = target.closest<HTMLElement>(triggerSelector);
      // A button that shows its own tooltip also speaks for the icons inside it.
      if (
        trigger &&
        [visible, pending].some(
          (open) => open?.target !== trigger && open?.target.contains(trigger),
        )
      )
        return;
      if (!trigger) return latest.current.hide();
      adoptNativeTooltip(trigger);
      if (trigger !== latest.current.anchor) latest.current.show(trigger);
    };
    const onPointerOver = ({ target, pointerType, buttons }: PointerEvent) => {
      // A finger only taps, and nothing should appear under a drag.
      if (pointerType === "touch" || buttons !== 0 || !(target instanceof Element)) return;
      const next = target.closest(`${triggerSelector}, button, a, [role=button]`);
      if (next === pointed) return;
      pointed = next;
      reveal(target);
    };
    const onPointerOut = ({ relatedTarget }: PointerEvent) => {
      if (relatedTarget) return;
      pointed = null;
      latest.current.hide();
    };
    const onPointerDown = () => {
      usesKeyboard = false;
      latest.current.hide();
    };
    const onKeyDown = () => {
      usesKeyboard = true;
    };
    const onFocusIn = ({ target }: FocusEvent) => {
      // A tapped text field also matches :focus-visible.
      if (usesKeyboard && target instanceof Element && target.matches(":focus-visible"))
        reveal(target);
    };
    const onFocusOut = () => latest.current.hide();
    // Capturing, so that a component inside a trigger can replace this tooltip with its own.
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    document.addEventListener("pointerover", onPointerOver, options);
    document.addEventListener("pointerout", onPointerOut, options);
    document.addEventListener("pointerdown", onPointerDown, options);
    document.addEventListener("keydown", onKeyDown, options);
    document.addEventListener("focusin", onFocusIn, options);
    document.addEventListener("focusout", onFocusOut, options);
    return () => listeners.abort();
  }, []);

  useLayoutEffect(() => {
    if (!anchor) return;
    const read = () => setText(tooltipText(anchor));
    read();
    // What a status icon means can change while the pointer rests on it.
    const observer = new MutationObserver(read);
    observer.observe(anchor, { attributes: true, attributeFilter: ["data-tooltip"] });
    return () => {
      observer.disconnect();
      setText(undefined);
    };
  }, [anchor]);

  if (!anchor || !text) return null;
  return (
    <TooltipBubble
      label={text}
      anchor={anchor}
      placement={anchor.closest("[data-tooltip-placement=above]") ? "above" : "below"}
      wrap
      className="line-clamp-[16] whitespace-pre-line wrap-anywhere"
    />
  );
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
    const above = rect.top - bubble.offsetHeight - 6;
    // "above" is for triggers over a native view, which would cover a bubble below them.
    if (placement === "left" || (placement === "above" && above < 8)) {
      const middle = rect.top + rect.height / 2 - bubble.offsetHeight / 2;
      const before = rect.left - bubble.offsetWidth - 6;
      setPosition({
        top: Math.max(8, Math.min(middle, window.innerHeight - bubble.offsetHeight - 8)),
        left: before >= 8 ? before : rect.right + 6,
      });
      return;
    }
    // A pane beside a native view keeps its bubbles to itself, if they fit.
    const pane = anchor.closest("[data-popover-boundary]")?.getBoundingClientRect();
    const start = pane && pane.width >= bubble.offsetWidth + 16 ? pane.left : 0;
    const left = Math.min(
      Math.max(start + 8, rect.left + rect.width / 2 - bubble.offsetWidth / 2),
      window.innerWidth - bubble.offsetWidth - 8,
    );
    const below = rect.bottom + 6;
    const fits = below + bubble.offsetHeight <= window.innerHeight - 8;
    const top = placement === "above" || !fits ? Math.max(8, above) : below;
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
