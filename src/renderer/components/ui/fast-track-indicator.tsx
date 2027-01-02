import { cn } from "../../lib/utils";
import { LightningIcon } from "./icons";

const label = "Fast track: skips the merge queue";

/** Marks a session, or its merge, that does not go through the merge queue. */
export function FastTrackIndicator({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      data-tooltip={label}
      data-slot="fast-track"
      className={cn(
        "inline-flex size-3 shrink-0 items-center justify-center align-[-0.125em] text-muted-foreground [&>svg]:size-3",
        className,
      )}
    >
      <LightningIcon />
    </span>
  );
}
