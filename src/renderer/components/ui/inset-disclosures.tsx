import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { isTouchPress } from "@/lib/last-press";
import { Button } from "./button";
import { IconButton } from "./icon-button";
import { ChevronIcon, CloseIcon } from "./icons";
import { LoadingSpinner } from "./loading-state";
import { TooltipBubble, useTooltip } from "./tooltip";

export interface InsetDisclosureSection {
  id: string;
  label: string;
  count: number;
  icon: ReactNode;
  summary: ReactNode;
  /** Concise inline label for compact horizontal strip placement (e.g. "1 running"). */
  compactLabel?: ReactNode;
  /** Primary actionable item preview surfaced directly on the resting strip. */
  preview?: ReactNode;
  /** The preview says enough: its badge is only a neutral count, and only of several. */
  quiet?: boolean;
  /** Long content, such as full reports, gets a taller sheet. */
  tall?: boolean;
  /** Independent controls that remain available when the disclosure is collapsed. */
  actions?: ReactNode;
  /** Secondary controls shown inside the expanded panel header rather than the resting strip. */
  panelActions?: ReactNode;
  accessibleLabel: string;
  accessibleDescription?: string;
  regionLabel: string;
  busy?: boolean;
  /** A fresh set requests one reveal of the matching data-inset-item rows. */
  arrivals?: ReadonlySet<string>;
  onOpen?(): void;
  /** Runs from the strip instead of opening the sheet; ignored while busy. */
  onActivate?(): void;
  /** Hover and keyboard-focus tooltip for a section with onActivate. */
  tooltip?: string;
  renderContent(collapse: () => void): ReactNode;
}

/**
 * Closes an open sheet on a finished click or tap outside it, without touching the event or focus.
 * Returns the handler that marks a press as part of the sheet. React also calls it for popovers
 * opened from the sheet, wherever they are in the DOM.
 */
function useOutsideClick(open: boolean, group: RefObject<HTMLElement | null>, close: () => void) {
  const inside = useRef(true);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    // The press under way when the sheet opens did not aim outside it.
    inside.current = true;
    const press = ({ target }: PointerEvent) => {
      // A dialog above the bar can come from the sheet and still be mounted elsewhere.
      const modal = target instanceof Element && target.closest('[aria-modal="true"]');
      inside.current = Boolean(modal && !modal.contains(group.current));
    };
    // A mouse click excludes scrollbar drags, and a finger's pointerup excludes scrolling.
    // iOS sends no click for plain text. Keys also click buttons, with detail 0.
    const release = (event: MouseEvent) => {
      const finished = event.type === "click" ? event.detail > 0 : isTouchPress(event);
      if (finished && !inside.current) closeRef.current();
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("pointerup", release, true);
    document.addEventListener("click", release, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("click", release, true);
    };
  }, [open, group]);
  return () => {
    inside.current = true;
  };
}

/** Exclusive disclosures rendered as a compact floating strip with upward sheets. */
export function InsetDisclosures({
  sections,
  afterSections,
}: {
  sections: readonly InsetDisclosureSection[];
  afterSections?: ReactNode;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const prefix = useId();
  const group = useRef<HTMLDivElement>(null);
  const openPanel = useRef<HTMLDivElement>(null);
  const markInside = useOutsideClick(openId !== null, group, () => setOpenId(null));
  const { anchor, hide, show } = useTooltip();
  const tooltip = sections.find((section) => section.id === anchor?.dataset.section)?.tooltip;
  const incoming = sections.find((section) => !section.onActivate && section.arrivals?.size);
  const handled = useRef<ReadonlySet<string> | undefined>(undefined);
  const expanding = useRef(false);
  useLayoutEffect(() => {
    const arrivals = incoming?.arrivals;
    if (!incoming || !arrivals || arrivals === handled.current) return;
    if (openId !== incoming.id) {
      expanding.current = true;
      setOpenId(incoming.id);
      return;
    }
    handled.current = arrivals;
    const expand = expanding.current;
    expanding.current = false;
    const panel = openPanel.current;
    if (!panel) return;
    const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-inset-item]")).filter(
      (row) => arrivals.has(row.dataset.insetItem!),
    );
    // Keep the reveal inside this bounded list, without moving the conversation or focus.
    if (!panel.contains(document.activeElement)) {
      const last = rows.at(-1);
      if (last) {
        const view = panel.getBoundingClientRect();
        const row = last.getBoundingClientRect();
        const heading = panel.firstElementChild?.getBoundingClientRect().height ?? 0;
        // A row taller than the list shows its start.
        panel.scrollTop += Math.max(
          0,
          Math.min(row.bottom - view.bottom, row.top - view.top - heading),
        );
      }
    }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
    if (expand)
      panel.animate?.(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ],
        timing,
      );
    for (const row of rows)
      row.animate?.(
        [
          { opacity: 0, transform: "translateY(8px)" },
          { opacity: 1, transform: "none" },
        ],
        timing,
      );
  }, [incoming, openId]);
  // Removed or directly activated work must not reopen itself if it arrives again later.
  if (openId !== null && !sections.some((section) => section.id === openId && !section.onActivate))
    setOpenId(null);

  const multiSection = sections.length > 1;

  return (
    <div
      ref={group}
      data-slot="inset-disclosures"
      className="@container/inset-strip relative w-full min-w-0"
      onKeyDown={(event) => {
        // A popover opened from a sheet handles its own keys; React bubbles them here.
        if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
        const headers = Array.from(
          group.current?.querySelectorAll<HTMLButtonElement>(
            '[data-slot="inset-disclosure-trigger"]',
          ) ?? [],
        );
        const index = headers.findIndex((header) => header === event.target);
        if (
          index >= 0 &&
          ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)
        ) {
          event.preventDefault();
          event.stopPropagation();
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? headers.length - 1
                : (index +
                    (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) +
                    headers.length) %
                  headers.length;
          headers[next]?.focus();
        }
        if (event.key === "Escape" && openId !== null) {
          event.preventDefault();
          event.stopPropagation();
          headers.find((header) => header.id === `${prefix}-${openId}-header`)?.focus();
          setOpenId(null);
        }
      }}
    >
      {sections.map((section) => {
        if (section.onActivate) return null;
        const open = section.id === openId;
        const panelId = `${prefix}-${section.id}-panel`;
        const collapse = () => {
          setOpenId(null);
          document.getElementById(`${prefix}-${section.id}-header`)?.focus();
        };
        return (
          <div
            key={`${section.id}-sheet`}
            ref={open ? openPanel : undefined}
            id={panelId}
            role="region"
            aria-label={section.regionLabel}
            aria-busy={section.busy}
            hidden={!open}
            onPointerDownCapture={markInside}
            className={cn(
              "absolute inset-x-0 bottom-full z-30 mb-3 min-w-0 overflow-y-auto overscroll-contain rounded-[12px] border border-hairline bg-popover/95 shadow-[inset_0_1px_0_var(--surface-rim),0_16px_40px_-10px_hsl(var(--shadow)/0.6)] backdrop-blur-xl",
              section.tall ? "max-h-[min(34rem,60dvh)]" : "max-h-[min(14rem,30vh)]",
              !open && "hidden",
            )}
          >
            {open && (
              <>
                <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-hairline bg-popover/95 px-3 py-2 backdrop-blur-md">
                  <div className="flex min-w-0 items-center gap-2 text-xs">
                    <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
                      {section.icon}
                    </span>
                    <span className="truncate font-semibold text-foreground">{section.label}</span>
                    {section.count > 0 && (
                      <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                        {section.count}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {section.panelActions}
                    <IconButton
                      iconSize="inline"
                      tooltip={`Collapse ${section.label}`}
                      ariaLabel={`Collapse ${section.label}`}
                      className="size-6 rounded-md text-muted-foreground hover:text-foreground"
                      onClick={collapse}
                    >
                      <CloseIcon size={12} />
                    </IconButton>
                  </div>
                </div>
                <div className="p-1.5">{section.renderContent(collapse)}</div>
              </>
            )}
          </div>
        );
      })}
      {sections.length > 0 && (
        <div data-slot="inset-disclosure-strip" className="flex min-w-0 items-center gap-1">
          {sections.map((section, index) => {
            const open = section.id === openId;
            const headerId = `${prefix}-${section.id}-header`;
            const panelId = `${prefix}-${section.id}-panel`;
            const expands = Boolean(section.preview) || !multiSection;
            const { onActivate } = section;
            const activating = Boolean(onActivate && section.busy);
            return (
              <Fragment key={section.id}>
                {index > 0 && (
                  <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-hairline" />
                )}
                <h2
                  className={cn(
                    "m-0 flex min-w-0 items-center text-xs font-medium",
                    expands ? "flex-1" : "shrink-0",
                  )}
                >
                  <Button
                    id={headerId}
                    data-slot="inset-disclosure-trigger"
                    data-section={section.id}
                    variant="ghost"
                    iconSize="inline"
                    className={cn(
                      "h-7 min-w-0 justify-start gap-1.5 rounded-[7px] px-2 text-xs font-medium text-foreground shadow-none hover:bg-foreground/[0.06] @max-[380px]/inset-strip:gap-1 @max-[380px]/inset-strip:px-1.5",
                      expands ? "w-full" : "shrink-0",
                      open && "bg-foreground/[0.08]",
                    )}
                    aria-label={section.accessibleLabel}
                    aria-description={section.accessibleDescription}
                    aria-expanded={onActivate ? undefined : open}
                    aria-controls={onActivate ? undefined : panelId}
                    aria-busy={activating || undefined}
                    // Unlike disabled, this keeps keyboard focus if the action fails.
                    aria-disabled={activating || undefined}
                    onMouseEnter={(event) => {
                      if (section.tooltip) show(event.currentTarget);
                    }}
                    onMouseLeave={hide}
                    onMouseDown={hide}
                    onPointerDownCapture={onActivate ? undefined : markInside}
                    onFocus={(event) => {
                      if (section.tooltip && event.currentTarget.matches(":focus-visible"))
                        show(event.currentTarget);
                    }}
                    onBlur={hide}
                    onClick={() => {
                      if (onActivate) {
                        if (!section.busy) onActivate();
                        return;
                      }
                      if (!open) section.onOpen?.();
                      setOpenId(open ? null : section.id);
                    }}
                  >
                    <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
                      {activating ? <LoadingSpinner /> : section.icon}
                    </span>
                    {section.preview ? (
                      <>
                        <span className="min-w-0 flex-1 truncate text-left font-medium text-foreground">
                          {section.preview}
                        </span>
                        <span
                          aria-hidden="true"
                          className="ml-auto flex shrink-0 items-center gap-1.5"
                        >
                          {(section.count > 1 || !section.quiet) && (
                            <span
                              className={cn(
                                "rounded px-1.5 py-0.5 text-xs font-medium",
                                section.quiet
                                  ? "bg-foreground/[0.08] text-muted-foreground"
                                  : "bg-attention-ink/8 text-attention-ink",
                                section.count > 1
                                  ? "tabular-nums"
                                  : "@max-[380px]/inset-strip:hidden",
                              )}
                            >
                              {section.count > 1 ? section.count : section.label}
                            </span>
                          )}
                          {!onActivate && (
                            <ChevronIcon
                              className={cn(
                                "shrink-0 text-muted-foreground transition-transform duration-150",
                                !open && "-rotate-90",
                              )}
                            />
                          )}
                        </span>
                      </>
                    ) : section.compactLabel && multiSection ? (
                      <span className="min-w-0 truncate tabular-nums">{section.compactLabel}</span>
                    ) : (
                      <>
                        <span className="min-w-0 truncate">{section.label}</span>
                        <span className="shrink-0 font-normal tabular-nums text-muted-foreground">
                          {section.count}
                        </span>
                        <span
                          aria-hidden="true"
                          className="ml-auto flex shrink-0 items-center gap-1.5 font-normal tabular-nums text-muted-foreground @max-[380px]/inset-strip:hidden"
                        >
                          {section.summary}
                        </span>
                        {!onActivate && (
                          <ChevronIcon
                            className={cn(
                              "shrink-0 text-muted-foreground transition-transform duration-150",
                              !open && "-rotate-90",
                            )}
                          />
                        )}
                      </>
                    )}
                  </Button>
                </h2>
                {section.actions}
              </Fragment>
            );
          })}
        </div>
      )}
      {afterSections}
      {anchor && tooltip && (
        <TooltipBubble label={tooltip} anchor={anchor} placement="above" wrap />
      )}
    </div>
  );
}
