import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LeftToolbarLayout } from "../../../utils/left-toolbar-preferences";
import { cn } from "../../lib/utils";
import { IconButton } from "./icon-button";
import { SidebarIcon } from "./icons";
import { NavigationRailContext } from "./navigation-rail-context";
import { NavigationRailLabelsContext } from "./navigation-rail-labels";

/** Stable layout track; disclosure overlays it without resizing the conversation. */
export function NavigationRail({
  label,
  header,
  actions,
  listHeading,
  footer,
  children,
  onOverlayRightChange,
  autoHide = false,
  drawer = false,
  layout = "dynamic",
  revealed = false,
  onRevealChange,
  retained = false,
}: {
  label: string;
  autoHide?: boolean;
  /** With `autoHide`: a modal drawer that only `revealed` opens, never hover or focus. */
  drawer?: boolean;
  layout?: LeftToolbarLayout;
  revealed?: boolean;
  retained?: boolean;
  onRevealChange?(revealed: boolean): void;
  header: ReactNode;
  actions?: ReactNode;
  /** Section label moves with the list; only header and footer stay fixed. */
  listHeading?: ReactNode;
  footer: ReactNode;
  children: ReactNode;
  onOverlayRightChange(right: number): void;
}) {
  const ref = useRef<HTMLElement>(null);
  const focusBeforeRail = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  // Escape keeps the rail collapsed until the pointer leaves it.
  const dismissed = useRef(false);
  const [canHover, setCanHover] = useState(() => window.matchMedia("(hover: hover)").matches);
  useLayoutEffect(() => {
    const media = window.matchMedia("(hover: hover)");
    const update = () => setCanHover(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [focused, setFocused] = useState(false);
  const [interacting, setInteracting] = useState(false);
  // Set between a rail press and its release: focus it moves is not keyboard focus.
  const pointerFocus = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [owners, setOwners] = useState<ReadonlySet<symbol>>(() => new Set());
  const retain = useCallback((owner: symbol, open: boolean) => {
    setOwners((current) => {
      const next = new Set(current);
      if (open) next.add(owner);
      else next.delete(owner);
      return next;
    });
  }, []);
  const menuOpen = retained || owners.size > 0;
  const active = (canHover && hovered) || focused || interacting || dragging || menuOpen;
  const visible = drawer ? revealed : !autoHide || revealed || active;
  const expanded =
    layout === "full" || (layout === "dynamic" && (active || (autoHide && revealed)));
  const labelsVisible = visible && expanded;
  const context = useMemo(() => ({ retain }), [retain]);

  useEffect(() => {
    const endPointer = () => {
      pointerFocus.current = false;
      setInteracting(false);
    };
    const endDrag = () => setDragging(false);
    // Activating a rail control can replace the hovered node; Chromium then dispatches no
    // pointerleave/mouseleave for the rail, so entering any outside element ends hover.
    // Movement inside brings back hover that a window blur ended: the pointer never left, so
    // no enter event follows.
    const pointerOver = (event: PointerEvent) => {
      const inside = event.target instanceof Node && !!ref.current?.contains(event.target);
      if (!inside) {
        dismissed.current = false;
        setHovered(false);
      } else if (event.pointerType !== "touch" && !dismissed.current) setHovered(true);
    };
    const blur = () => {
      setHovered(false);
      setInteracting(false);
      setDragging(false);
      if (!drawer) onRevealChange?.(false);
    };
    window.addEventListener("pointerover", pointerOver);
    window.addEventListener("pointerup", endPointer);
    window.addEventListener("pointercancel", endPointer);
    window.addEventListener("dragend", endDrag);
    window.addEventListener("drop", endDrag);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerover", pointerOver);
      window.removeEventListener("pointerup", endPointer);
      window.removeEventListener("pointercancel", endPointer);
      window.removeEventListener("dragend", endDrag);
      window.removeEventListener("drop", endDrag);
      window.removeEventListener("blur", blur);
    };
  }, [drawer, onRevealChange]);

  useEffect(() => {
    // Claim Escape only to collapse a revealed or expanded rail. A resting Dynamic rail must
    // leave Escape to the window-level dismissal of panels such as Changes or Session tree.
    const dismissible = autoHide ? visible : layout === "dynamic" && active;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || menuOpen || !dismissible) return;
      event.preventDefault();
      dismissed.current = true;
      setHovered(false);
      onRevealChange?.(false);
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && ref.current?.contains(activeElement)) {
        if (autoHide) focusBeforeRail.current?.focus({ preventScroll: true });
        if (document.activeElement === activeElement) activeElement.blur();
      }
      setFocused(false);
    };
    // Nested popovers dismiss on document first; they own the first Escape.
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [autoHide, layout, menuOpen, visible, active, onRevealChange]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      // A drawer covers the screen for a moment; nothing lays itself out beside it.
      onOverlayRightChange(
        !drawer && rect.width > 0 && (autoHide || rect.width > 54) ? rect.right : 0,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      onOverlayRightChange(0);
    };
  }, [onOverlayRightChange, autoHide, drawer]);

  return (
    <NavigationRailLabelsContext.Provider value={labelsVisible}>
      <NavigationRailContext.Provider value={context}>
        {drawer && visible && (
          <div
            aria-hidden="true"
            data-slot="project-rail-scrim"
            className="absolute inset-0 z-50 bg-black/25 motion-safe:animate-fade-in dark:bg-black/45"
            onClick={() => onRevealChange?.(false)}
          />
        )}
        {autoHide && !drawer && (
          <div
            aria-hidden="true"
            data-slot="project-rail-edge"
            className="absolute bottom-0 left-0 top-title-bar z-40 w-2 [app-region:no-drag]"
            onPointerEnter={(event) => {
              if (event.pointerType !== "touch") onRevealChange?.(true);
            }}
            onPointerLeave={(event) => {
              if (
                !(event.relatedTarget instanceof Node) ||
                !ref.current?.contains(event.relatedTarget)
              )
                onRevealChange?.(false);
            }}
            onDragEnter={() => onRevealChange?.(true)}
          />
        )}
        <nav
          ref={ref}
          aria-label={label}
          data-slot="project-rail"
          data-auto-hide={autoHide}
          data-drawer={drawer || undefined}
          inert={drawer && !visible}
          data-revealed={autoHide && visible}
          data-expanded={expanded}
          data-labels-visible={labelsVisible}
          data-layout={layout}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") setHovered(true);
          }}
          onPointerLeave={() => {
            setHovered(false);
            // Lifting a finger also leaves the rail.
            if (!drawer) onRevealChange?.(false);
          }}
          // Every control here opens another view or a dialog.
          onClick={(event) => {
            if (drawer && event.target instanceof Element && event.target.closest("button"))
              onRevealChange?.(false);
          }}
          onPointerDown={() => {
            pointerFocus.current = true;
            setInteracting(true);
          }}
          onDragStart={() => setDragging(true)}
          onDragEnter={() => setDragging(true)}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              setDragging(false);
          }}
          // Tabbing into the rail reveals it. Pointer focus must not hold it over the destination.
          onFocusCapture={(event) => {
            const { currentTarget, relatedTarget, target } = event;
            if (!currentTarget.contains(target)) return;
            if (autoHide && !currentTarget.contains(relatedTarget)) {
              focusBeforeRail.current =
                !pointerFocus.current && relatedTarget instanceof HTMLElement
                  ? relatedTarget
                  : null;
            }
            setFocused(!pointerFocus.current);
          }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
          }}
          className={cn(
            "absolute bottom-0 left-0 z-50 flex max-w-[calc(100vw-1rem)] flex-col gap-1 overflow-hidden border-r border-transparent bg-chassis pt-2 text-sidebar-foreground transition-[width,box-shadow,background-color,border-color] duration-150 select-none motion-reduce:transition-none",
            !drawer && "top-title-bar",
            drawer &&
              "top-0 pt-(--title-bar-height) phone:pt-2 w-[calc(min(20rem,100vw-3.5rem)+var(--safe-left))] pl-(--safe-left) transition-[translate,visibility] duration-200 [&_[data-slot=icon-button-label]]:text-sm",
            // Too low for three separate scroll areas, a phone on its side scrolls the whole drawer.
            drawer &&
              "[@media(max-height:500px)]:overflow-y-auto [@media(max-height:500px)]:[&>div]:max-h-none [@media(max-height:500px)]:[&>div]:flex-none",
            drawer && !visible && "invisible -translate-x-full",
            drawer
              ? undefined
              : expanded
                ? "w-60 [&_[data-slot=icon-button-label]]:visible"
                : "w-[54px] narrow:w-11 [&_[data-slot=icon-button-label]]:invisible",
            visible &&
              expanded &&
              (autoHide || layout === "dynamic") &&
              "rounded-r-[10px] border-hairline bg-inspector shadow-xl",
            !drawer && !visible && "w-0 narrow:w-0 border-r-0",
          )}
        >
          <div className="flex max-h-[30%] shrink-0 flex-col">
            <div className="shrink-0 px-1">{header}</div>
            <div className="overflow-x-hidden overflow-y-auto px-1 pb-2">
              {actions}
              {layout === "dynamic" && (
                <IconButton
                  tooltip="Show navigation labels"
                  label="Projects and actions"
                  className="hidden h-9 [@media(hover:none)]:grid"
                  onClick={(event) => event.currentTarget.focus()}
                >
                  <SidebarIcon size={18} />
                </IconButton>
              )}
            </div>
          </div>
          <div
            data-slot="project-rail-scroll"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain border-t border-hairline-subtle pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <div className="flex min-w-0 shrink-0 flex-col gap-1">
              {listHeading}
              <div
                role="region"
                aria-label="Projects"
                tabIndex={0}
                className="flex min-w-0 flex-col gap-1 px-1 pb-2"
              >
                {children}
              </div>
            </div>
          </div>
          <div className="max-h-[45%] shrink-0 overflow-y-auto overflow-x-hidden border-t border-hairline-subtle px-1 pt-1 pb-[max(0.5rem,var(--safe-bar))]">
            {footer}
          </div>
        </nav>
      </NavigationRailContext.Provider>
    </NavigationRailLabelsContext.Provider>
  );
}
