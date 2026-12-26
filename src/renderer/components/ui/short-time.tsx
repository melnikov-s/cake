import { shortDateTime } from "@/lib/short-date-time";
import { cn } from "@/lib/utils";

/** A compact date and time for lists. The tooltip and the attribute keep the exact one. */
export function ShortTime({ at, className }: { at: string | number; className?: string }) {
  const date = new Date(at);
  const valid = !Number.isNaN(date.valueOf());
  return (
    <time
      className={cn("whitespace-nowrap tabular-nums", className)}
      dateTime={valid ? date.toISOString() : undefined}
      title={valid ? date.toLocaleString() : undefined}
    >
      {shortDateTime(at)}
    </time>
  );
}
