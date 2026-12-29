import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A count whose digits roll like a dial: up when it rises, down when it falls. It never rolls when
 * it first appears. The digits are decorative, so the owner's accessible name must say the count.
 */
export function RollingCount({
  count,
  changeKey,
  className,
}: {
  count: number;
  /** What is counted. The number nudges when this changes and the count does not. */
  changeKey?: string;
  className?: string;
}) {
  // Every value on the way stays rendered until the roll ends, also when another change redirects it.
  const [range, setRange] = useState({ count, low: count, high: count });
  if (range.count !== count)
    setRange({ count, low: Math.min(range.low, count), high: Math.max(range.high, count) });

  const root = useRef<HTMLSpanElement>(null);
  const previous = useRef({ count, changeKey });
  useLayoutEffect(() => {
    const { count: oldCount, changeKey: oldKey } = previous.current;
    previous.current = { count, changeKey };
    if (oldCount !== count || oldKey === changeKey) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    root.current?.animate?.([{ translate: "0 0" }, { translate: "0 -3px" }, { translate: "0 0" }], {
      duration: 240,
      easing: "ease-in-out",
    });
  }, [count, changeKey]);

  // Room for two digits from the start, so 9 to 10 moves nothing beside the number.
  const places = Math.max(2, String(range.high).length);
  return (
    <span
      ref={root}
      aria-hidden="true"
      data-slot="rolling-count"
      className={cn("inline-flex h-lh overflow-clip tabular-nums", className)}
    >
      {Array.from({ length: places }, (_, index) => {
        const place = places - 1 - index;
        const position = (value: number) => Math.floor(value / 10 ** place);
        const low = position(range.low);
        return (
          <span
            key={place}
            className="relative block h-lh w-[1ch] ease-in-out motion-safe:transition-[translate] motion-safe:duration-400"
            style={{ translate: `0 calc(${position(count)} * -1lh)` }}
            // The ones move on every change, so they are the last to stop.
            onTransitionEnd={
              place === 0 ? () => setRange({ count, low: count, high: count }) : undefined
            }
          >
            {Array.from({ length: position(range.high) - low + 1 }, (_, offset) => {
              const value = low + offset;
              return (
                <span
                  key={value}
                  className="absolute inset-x-0 text-center"
                  style={{ top: `calc(${value} * 1lh)` }}
                >
                  {place > 0 && value === 0 ? "" : value % 10}
                </span>
              );
            })}
          </span>
        );
      })}
    </span>
  );
}
