import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { fittingStatusCount } from "@/lib/session-status";
import { Badge } from "./badge";
import { TooltipBubble, useTooltip } from "./tooltip";

export interface StatusStripItem {
  /** Complete original key, always shown in the tooltip. */
  id: string;
  /** Readable form of the key; omitted when the text stands on its own. */
  label?: string;
  text: string;
}

function StatusText({
  item,
  separated,
  last = false,
}: {
  item: StatusStripItem;
  separated: boolean;
  last?: boolean;
}) {
  return (
    <span
      className={cn(
        "max-w-64 shrink-0 truncate",
        separated && "before:mx-1.5 before:content-['·']",
        // The last one takes whatever room is left rather than a fixed share of it.
        last && "max-w-none min-w-0 shrink",
      )}
    >
      {[item.label, item.text].filter(Boolean).join(" ") || item.id}
    </span>
  );
}

/**
 * Short key/value statuses on exactly one line. Statuses that do not fit collapse into a
 * count; hovering or focusing the strip shows every original key and complete value.
 */
export function StatusStrip({
  label,
  items,
}: {
  /** Accessible name of the whole strip. */
  label: string;
  items: readonly StatusStripItem[];
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fitting, setFitting] = useState(items.length);
  const { anchor, hide, show } = useTooltip();
  const detailsId = useId();
  const fit = useCallback(() => {
    const strip = stripRef.current;
    const measure = measureRef.current;
    if (!strip || !measure) return;
    // The hidden row holds natural widths, so the result never depends on what is shown now.
    const widths = Array.from(measure.children, (child) => child.getBoundingClientRect().width);
    const overflowWidth = widths.pop() ?? 0;
    setFitting(fittingStatusCount(strip.getBoundingClientRect().width, widths, overflowWidth));
  }, []);
  // Every commit can carry new statuses; resizing happens without one.
  useLayoutEffect(fit);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(fit);
    if (stripRef.current) observer.observe(stripRef.current);
    if (measureRef.current) observer.observe(measureRef.current);
    return () => observer.disconnect();
  }, [fit]);

  const visible = items.slice(0, fitting);
  const hidden = items.length - visible.length;
  return (
    <div
      ref={stripRef}
      data-slot="status-strip"
      className="relative flex min-w-8 flex-1 items-center text-xs text-muted-foreground"
    >
      <div
        role="status"
        aria-label={label}
        aria-describedby={detailsId}
        tabIndex={0}
        className="-mx-1 flex min-w-0 cursor-default items-center rounded-sm px-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/25"
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={hide}
        onFocus={(event) => {
          // Pointer focus is already covered by hover.
          if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
        }}
        onBlur={hide}
      >
        <span id={detailsId} className="sr-only">
          {items.map((item) => `${item.id}: ${item.text}`).join(", ")}
        </span>
        <div aria-hidden="true" className="flex min-w-0 items-center">
          {visible.map((item, index) => (
            <StatusText
              key={item.id}
              item={item}
              separated={index > 0}
              last={index === visible.length - 1}
            />
          ))}
          {hidden > 0 && (
            <Badge size="xs" className={cn("shrink-0", visible.length > 0 && "ml-1.5")}>
              +{hidden}
            </Badge>
          )}
        </div>
      </div>
      <div
        aria-hidden="true"
        inert
        className="pointer-events-none invisible absolute top-0 left-0 size-0 overflow-hidden"
      >
        <div ref={measureRef} data-slot="status-strip-measure" className="flex w-max">
          {items.map((item, index) => (
            <StatusText key={item.id} item={item} separated={index > 0} />
          ))}
          {/* Padding stands in for the badge's margin, which a measured box would exclude. */}
          <div className="shrink-0 pl-1.5">
            <Badge size="xs">+{items.length}</Badge>
          </div>
        </div>
      </div>
      {anchor && (
        <TooltipBubble
          anchor={anchor}
          placement="above"
          wrap
          className="max-w-[min(28rem,calc(100vw-1rem))]"
          label={
            <span className="grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-3 gap-y-1 py-0.5 [overflow-wrap:anywhere]">
              {items.map((item) => (
                <span key={item.id} className="contents">
                  <span className="font-normal text-muted-foreground">{item.id}</span>
                  <span>{item.text}</span>
                </span>
              ))}
            </span>
          }
        />
      )}
    </div>
  );
}
