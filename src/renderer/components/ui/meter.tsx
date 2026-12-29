import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

const tones = {
  accent: "bg-accent",
  warning: "bg-warning",
  destructive: "bg-destructive",
};
export type MeterTone = keyof typeof tones;

/**
 * How much of something is used, from 0 to 1. Until the value is known it is an empty track. The bar
 * then fills up to it, and moves from there to each later value.
 */
export function Meter({
  value,
  label,
  tone = "accent",
  fills = false,
  className,
}: {
  value: number | undefined;
  /** Leave out where the text beside it already says the value. */
  label?: string;
  tone?: MeterTone;
  /** Also fill up from empty when it first appears with a value. */
  fills?: boolean;
  className?: string;
}) {
  const percent = Math.min(1, Math.max(0, value ?? 0)) * 100;
  const bar: CSSProperties & { "--meter": string } = { "--meter": `${percent}%` };
  return (
    <div
      data-slot="meter"
      {...(label === undefined || value === undefined
        ? { "aria-hidden": true }
        : {
            role: "meter",
            "aria-label": label,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": Math.round(percent),
          })}
      className={cn("h-2 overflow-hidden rounded-full bg-foreground/10", className)}
    >
      <div
        className={cn(
          "h-full w-(--meter) rounded-full transition-[width,background-color] duration-700 ease-out motion-reduce:transition-none",
          fills && "starting:w-[0%]",
          tones[tone],
        )}
        style={bar}
      />
    </div>
  );
}
