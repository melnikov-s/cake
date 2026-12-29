import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "./skeleton";

/**
 * One value in a line of text, or a placeholder as high as its digits while `children` is
 * undefined. The line keeps its height, so nothing moves when the value arrives. The placeholder
 * shows only after 300 ms, so a fast answer doesn't flicker.
 */
export function PendingValue({
  children,
  className,
}: {
  children: ReactNode;
  /** The width of the placeholder, near that of the value. */
  className: string;
}) {
  if (children !== undefined) return children;
  return (
    // The outer span gives it a whole line of text, also as an item of a flex row.
    <span>
      <Skeleton
        className={cn(
          "inline-block h-[0.72em] max-w-full rounded-[3px] bg-foreground/12 animate-[fade-in_120ms_ease-out_300ms_both]",
          className,
        )}
      />
    </span>
  );
}
