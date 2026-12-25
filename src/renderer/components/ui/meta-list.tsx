import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Short facts side by side, set apart by space instead of separator characters. */
export function MetaList({
  items,
  className,
}: {
  items: readonly ReactNode[];
  className?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-baseline gap-x-3", className)}>
      {items
        .filter((item) => item !== undefined && item !== null && item !== false && item !== "")
        .map((item, index) => (
          <span key={index} className="min-w-0">
            {item}
            {/* Keeps copied text and accessible names from running together. */}{" "}
          </span>
        ))}
    </span>
  );
}
