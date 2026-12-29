import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Stands in for one line or block of content that is still loading. */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span aria-hidden="true" className={cn("block h-3 rounded bg-muted", className)} {...props} />
  );
}

/** Keeps its place from the start, but shows only after 300 ms, so a fast load doesn't flicker. */
export function AfterLoadingDelay({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("animate-[fade-in_120ms_ease-out_both]", className)}
      style={{ animationDelay: "300ms" }}
    >
      {children}
    </div>
  );
}
