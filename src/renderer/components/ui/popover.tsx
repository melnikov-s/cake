import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button, type ButtonProps } from "./button";
import { IconButton, type IconButtonProps } from "./icon-button";
import { NumberedIconButton, type NumberedIconButtonProps } from "./numbered-icon-button";
import { cn } from "@/lib/utils";
import { registerFullscreenEscapeOverlay } from "@/lib/fullscreen-escape";
import { DictationIndicatorContext } from "../../dictation/dictation-indicator-context";
import { safeViewport } from "@/lib/safe-viewport";

import { NavigationRailContext } from "./navigation-rail-context";

type PopoverSide = "top" | "right" | "bottom" | "left" | "left-or-vertical";
type PopoverAlign = "start" | "center" | "end";

interface PopoverContextValue {
  contentId: string;
  open: boolean;
  setOpen(open: boolean): void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

const PopoverContext = createContext<PopoverContextValue | null>(null);

/** A tool workspace's toolbar can anchor popovers outside its visible Cake pane. */
export const PopoverBoundaryContext = createContext<{
  pane: RefObject<HTMLElement | null>;
  /** Without that pane a popover opens over the native view. Its bottom edge, or 0 once closed. */
  onCoverNativeView?(bottom: number): void;
} | null>(null);

function usePopoverContext(component: string) {
  const context = useContext(PopoverContext);
  if (!context) throw new Error(`${component} must be rendered inside Popover`);
  return context;
}

export interface PopoverProps {
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
}

export function Popover({
  children,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
}: PopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentId = useId();
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const open = controlledOpen ?? uncontrolledOpen;
  const rail = useContext(NavigationRailContext);
  const [railOwner] = useState(() => Symbol("rail-popover"));
  const retainRail = rail?.retain;
  useLayoutEffect(() => {
    if (!open || !retainRail) return;
    retainRail(railOwner, true);
    return () => retainRail(railOwner, false);
  }, [open, retainRail, railOwner]);
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [controlledOpen],
  );
  const value = useMemo(
    () => ({ contentId, open, setOpen, triggerRef }),
    [contentId, open, setOpen],
  );
  return <PopoverContext.Provider value={value}>{children}</PopoverContext.Provider>;
}

export function PopoverTrigger({
  onClick,
  "aria-haspopup": ariaHasPopup = "dialog",
  ...props
}: ButtonProps) {
  const { contentId, open, setOpen, triggerRef } = usePopoverContext("PopoverTrigger");
  return (
    <Button
      {...props}
      ref={triggerRef}
      aria-controls={contentId}
      aria-expanded={open}
      aria-haspopup={ariaHasPopup}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(!open);
      }}
    />
  );
}

export function PopoverIconTrigger({
  onClick,
  "aria-haspopup": ariaHasPopup = "dialog",
  ...props
}: IconButtonProps) {
  const { contentId, open, setOpen, triggerRef } = usePopoverContext("PopoverIconTrigger");
  return (
    <IconButton
      {...props}
      ref={triggerRef}
      aria-controls={contentId}
      aria-expanded={open}
      aria-haspopup={ariaHasPopup}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(!open);
      }}
    />
  );
}

export function PopoverNumberedIconTrigger({
  onClick,
  "aria-haspopup": ariaHasPopup = "dialog",
  ...props
}: NumberedIconButtonProps) {
  const { contentId, open, setOpen, triggerRef } = usePopoverContext("PopoverNumberedIconTrigger");
  return (
    <NumberedIconButton
      {...props}
      ref={triggerRef}
      aria-controls={contentId}
      aria-expanded={open}
      aria-haspopup={ariaHasPopup}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) setOpen(!open);
      }}
    />
  );
}

export interface PopoverContentProps extends HTMLAttributes<HTMLDivElement> {
  align?: PopoverAlign;
  anchorRef?: RefObject<HTMLElement | null>;
  /** Pointer location for a context menu; keyboard menus remain anchored to their trigger. */
  anchorPoint?: { x: number; y: number };
  /** Constrain to the nearest marked ancestor, or the workspace's supplied Cake pane. */
  boundary?: "viewport" | "nearest-ancestor";
  offset?: number;
  side?: PopoverSide;
  motion?: "none" | "bouncy";
  /** Hover previews must not move keyboard focus when they appear. */
  focusOnOpen?: boolean;
  /** Visible and pointer-targetable, but not a keyboard popup until activated. */
  preview?: boolean;
  /** Override Escape's default return to the anchor. */
  restoreFocus?(): void;
  /** Preferred focus target within the content, applied once after opening is visible. */
  initialFocusSelector?: string;
  /** Let explicit popup dismissal take precedence over an input consuming Escape. */
  dismissOnEscapeCapture?: boolean;
}

export function PopoverContent({
  align = "center",
  anchorRef,
  anchorPoint,
  boundary = "viewport",
  children,
  className,
  offset = 8,
  side = "bottom",
  motion = "none",
  initialFocusSelector,
  focusOnOpen = true,
  preview = false,
  restoreFocus,
  dismissOnEscapeCapture = false,
  style,
  ...props
}: PopoverContentProps) {
  const { contentId, open, setOpen, triggerRef } = usePopoverContext("PopoverContent");
  const effectiveAnchorRef = anchorRef ?? triggerRef;
  const inheritedBoundary = useContext(PopoverBoundaryContext);
  const inheritedBoundaryRef = inheritedBoundary?.pane;
  const onCoverNativeView = inheritedBoundary?.onCoverNativeView;
  const contentRef = useRef<HTMLDivElement>(null);
  // DOM presence only: dismissal remains immediate while the visual shell collapses.
  const [exiting, setExiting] = useState(false);
  const interruptedFrame = useRef<Keyframe | null>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    originX: number;
    originY: number;
    bottom: number;
    bounded: boolean;
    ready: boolean;
    maxWidth?: number;
    maxHeight?: number;
  }>({ left: 0, top: 0, originX: 0, originY: 0, bottom: 0, bounded: false, ready: false });
  const updatePosition = useCallback(() => {
    const anchor = effectiveAnchorRef.current;
    const content = contentRef.current;
    if (!anchor || !content) return;
    const boundaryElement =
      boundary === "nearest-ancestor"
        ? (anchor.closest<HTMLElement>("[data-popover-boundary]") ?? inheritedBoundaryRef?.current)
        : null;
    const rect = boundaryElement?.getBoundingClientRect();
    const safe = safeViewport();
    const bounds = {
      left: Math.max(safe.left, rect?.left ?? 0),
      top: Math.max(safe.top, rect?.top ?? 0),
      right: Math.min(safe.right, rect?.right ?? window.innerWidth),
      bottom: Math.min(safe.bottom, rect?.bottom ?? window.innerHeight),
    };
    const next = calculatePopoverPosition(
      anchorPoint
        ? {
            left: anchorPoint.x,
            right: anchorPoint.x,
            top: anchorPoint.y,
            bottom: anchorPoint.y,
            width: 0,
            height: 0,
          }
        : anchor.getBoundingClientRect(),
      {
        width: content.offsetWidth,
        height: side === "left-or-vertical" ? content.scrollHeight + 2 : content.offsetHeight,
      },
      bounds,
      side,
      align,
      offset,
    );
    const anchorRect = anchor.getBoundingClientRect();
    setPosition({
      ...next,
      originX: Math.max(
        0,
        Math.min(content.offsetWidth, anchorRect.left + anchorRect.width / 2 - next.left),
      ),
      originY: Math.max(
        0,
        Math.min(content.offsetHeight, anchorRect.top + anchorRect.height / 2 - next.top),
      ),
      bottom: next.top + content.offsetHeight,
      bounded: boundaryElement !== null && boundaryElement !== undefined,
      ready: true,
      maxWidth: boundaryElement ? Math.max(0, bounds.right - bounds.left - 16) : undefined,
      maxHeight:
        next.maxHeight ??
        (boundaryElement ? Math.max(0, bounds.bottom - bounds.top - 16) : undefined),
    });
  }, [align, anchorPoint, boundary, effectiveAnchorRef, inheritedBoundaryRef, offset, side]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition, children, position.maxWidth, position.maxHeight]);

  const coveredBottom =
    open && position.ready && boundary === "nearest-ancestor" && !position.bounded
      ? position.bottom
      : 0;
  useLayoutEffect(() => onCoverNativeView?.(coveredBottom), [coveredBottom, onCoverNativeView]);
  useLayoutEffect(() => () => onCoverNativeView?.(0), [onCoverNativeView]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (motion !== "bouncy" || !content) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setExiting(false);
      return;
    }
    if (open) setExiting(true);
    const from = interruptedFrame.current ?? {
      opacity: open ? 0 : 1,
      transform: open ? "scale(0.78, 0.86)" : "scale(1)",
    };
    interruptedFrame.current = null;
    const animation = content.animate(
      open
        ? [
            { ...from, easing: "cubic-bezier(0.22, 0.8, 0.3, 1)" },
            { opacity: 1, transform: "scale(1.035, 1.02)", offset: 0.6, easing: "ease-in-out" },
            { opacity: 1, transform: "scale(0.993, 0.996)", offset: 0.82, easing: "ease-in-out" },
            { opacity: 1, transform: "scale(1)" },
          ]
        : [from, { opacity: 0, transform: "scale(0.78, 0.86)" }],
      {
        duration: open ? 420 : 180,
        easing: open ? "linear" : "cubic-bezier(0.4, 0, 1, 1)",
        fill: "both",
      },
    );
    animation.onfinish = () => {
      if (!open) setExiting(false);
    };
    return () => {
      if (animation.playState === "running") {
        const computed = getComputedStyle(content);
        interruptedFrame.current = { opacity: computed.opacity, transform: computed.transform };
      }
      animation.onfinish = null;
      animation.cancel();
    };
  }, [motion, open]);

  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      return;
    }
    // The first portal commit is transparent until its position is measured. Wait for
    // the placed commit.
    if (!position.ready || !focusOnOpen || preview) return;
    if (!prevOpenRef.current) {
      prevOpenRef.current = true;
      const content = contentRef.current;
      const preferred = initialFocusSelector
        ? content?.querySelector<HTMLElement>(initialFocusSelector)
        : undefined;
      if (preferred) preferred.focus();
      else if (content && !content.contains(document.activeElement)) {
        const focusable = content.querySelector<HTMLElement>(
          'input:not([disabled]), button:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        focusable?.focus();
      }
    }
  }, [focusOnOpen, initialFocusSelector, open, position.ready, preview]);

  const updatePositionRef = useRef(updatePosition);
  updatePositionRef.current = updatePosition;
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  const dismissWithFocus = useCallback(() => {
    setOpenRef.current(false);
    if (restoreFocusRef.current) restoreFocusRef.current();
    else effectiveAnchorRef.current?.focus({ preventScroll: true });
  }, [effectiveAnchorRef]);
  useLayoutEffect(() => {
    if (open && !preview && contentRef.current)
      return registerFullscreenEscapeOverlay(contentRef.current, dismissWithFocus);
  }, [open, preview, dismissWithFocus]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof Node) ||
        contentRef.current?.contains(target) ||
        effectiveAnchorRef.current?.contains(target)
      )
        return;
      setOpenRef.current(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismissWithFocus();
    };
    const reposition = () => updatePositionRef.current();
    if (!preview) {
      document.addEventListener("pointerdown", dismiss, true);
      document.addEventListener("keydown", escape, dismissOnEscapeCapture);
    }
    document.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    const observer =
      "ResizeObserver" in globalThis ? new globalThis.ResizeObserver(reposition) : undefined;
    if (contentRef.current) observer?.observe(contentRef.current);
    if (effectiveAnchorRef.current) observer?.observe(effectiveAnchorRef.current);
    const boundaryElement =
      boundary === "nearest-ancestor"
        ? (effectiveAnchorRef.current?.closest<HTMLElement>("[data-popover-boundary]") ??
          inheritedBoundaryRef?.current)
        : null;
    if (boundaryElement) observer?.observe(boundaryElement);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape, dismissOnEscapeCapture);
      document.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      observer?.disconnect();
    };
  }, [
    boundary,
    dismissOnEscapeCapture,
    dismissWithFocus,
    effectiveAnchorRef,
    inheritedBoundaryRef,
    open,
    preview,
  ]);

  if ((!open && !exiting) || !("document" in globalThis)) return null;
  return createPortal(
    <div
      {...props}
      id={contentId}
      ref={contentRef}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        if (event.defaultPrevented || props.role !== "menu") return;
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])'),
        );
        const index = items.findIndex((item) => item === document.activeElement);
        const next =
          event.key === "ArrowDown"
            ? (index + 1) % items.length
            : event.key === "ArrowUp"
              ? (index - 1 + items.length) % items.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : undefined;
        if (next === undefined || !items.length) return;
        event.preventDefault();
        items[next]?.focus();
      }}
      onClick={(event) => {
        props.onClick?.(event);
        if (
          props.role === "menu" &&
          !event.defaultPrevented &&
          event.target instanceof Element &&
          event.target.closest('[role^="menuitem"]:not([disabled])')
        )
          effectiveAnchorRef.current?.focus({ preventScroll: true });
      }}
      role={props.role ?? "dialog"}
      inert={!open}
      aria-hidden={!open || preview || undefined}
      data-chat-picker-preview={preview ? "" : undefined}
      data-state={open ? "open" : "closed"}
      className={cn(
        "fixed z-50 max-h-[calc(100vh-16px-var(--safe-top)-var(--safe-bottom))] max-w-[calc(100vw-16px-var(--safe-left)-var(--safe-right))] overflow-auto rounded-lg border border-border/85 bg-popover/95 p-2.5 text-popover-foreground shadow-xl ring-1 ring-black/5 dark:ring-white/10 backdrop-blur-xl",
        !open && "pointer-events-none",
        className,
      )}
      style={{
        ...style,
        left: position.left,
        top: position.top,
        maxWidth: position.maxWidth ?? style?.maxWidth,
        maxHeight: position.maxHeight ?? style?.maxHeight,
        transformOrigin:
          motion === "bouncy" ? `${position.originX}px ${position.originY}px` : undefined,
        // Not visibility: a child that transitions all properties would still count as
        // hidden when the popup is placed, and could not take focus.
        opacity: position.ready ? style?.opacity : 0,
      }}
    >
      {/* A field in here shows its own microphone, not the one of a composer that opened this. */}
      <DictationIndicatorContext.Provider value={undefined}>
        {children}
      </DictationIndicatorContext.Provider>
    </div>,
    document.body,
  );
}

export function calculatePopoverPosition(
  trigger: Pick<DOMRect, "top" | "right" | "bottom" | "left" | "width" | "height">,
  content: Pick<DOMRect, "width" | "height">,
  boundary: {
    left?: number;
    top?: number;
    right?: number;
    bottom?: number;
    width?: number;
    height?: number;
  },
  requestedSide: PopoverSide,
  align: PopoverAlign,
  offset: number,
) {
  const margin = 8;
  const boundaryLeft = boundary.left ?? 0;
  const boundaryTop = boundary.top ?? 0;
  const boundaryRight = boundary.right ?? boundaryLeft + (boundary.width ?? 0);
  const boundaryBottom = boundary.bottom ?? boundaryTop + (boundary.height ?? 0);
  const roomAbove = trigger.top - boundaryTop;
  const roomBelow = boundaryBottom - trigger.bottom;
  const roomLeft = trigger.left - boundaryLeft;
  const roomRight = boundaryRight - trigger.right;
  let side = requestedSide;
  let maxHeight: number | undefined;
  if (side === "left-or-vertical") {
    side =
      content.width <= roomLeft - offset - margin
        ? "left"
        : content.height <= roomBelow - offset - margin || roomBelow >= roomAbove
          ? "bottom"
          : "top";
    maxHeight = Math.max(
      0,
      side === "left"
        ? boundaryBottom - boundaryTop - margin * 2
        : (side === "bottom" ? roomBelow : roomAbove) - offset - margin,
    );
  }
  if (
    requestedSide !== "left-or-vertical" &&
    side === "bottom" &&
    content.height > roomBelow - offset &&
    roomAbove > roomBelow
  )
    side = "top";
  else if (side === "top" && content.height > roomAbove - offset && roomBelow > roomAbove)
    side = "bottom";
  else if (side === "right" && content.width > roomRight - offset && roomLeft > roomRight)
    side = "left";
  else if (side === "left" && content.width > roomLeft - offset && roomRight > roomLeft)
    side = "right";

  const height = Math.min(content.height, maxHeight ?? content.height);
  let left =
    side === "right"
      ? trigger.right + offset
      : side === "left"
        ? trigger.left - content.width - offset
        : alignedCoordinate(trigger.left, trigger.width, content.width, align);
  let top =
    side === "bottom"
      ? trigger.bottom + offset
      : side === "top"
        ? trigger.top - height - offset
        : alignedCoordinate(trigger.top, trigger.height, height, align);
  left = Math.min(
    Math.max(boundaryLeft + margin, left),
    Math.max(boundaryLeft + margin, boundaryRight - content.width - margin),
  );
  top = Math.min(
    Math.max(boundaryTop + margin, top),
    Math.max(boundaryTop + margin, boundaryBottom - height - margin),
  );
  return maxHeight === undefined ? { left, top } : { left, top, maxHeight };
}

function alignedCoordinate(
  start: number,
  anchorSize: number,
  contentSize: number,
  align: PopoverAlign,
) {
  if (align === "start") return start;
  if (align === "end") return start + anchorSize - contentSize;
  return start + (anchorSize - contentSize) / 2;
}
