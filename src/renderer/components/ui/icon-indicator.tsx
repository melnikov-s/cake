import type { ReactNode } from "react";

/** Read-only icon aligned with IconButton, without action or disabled-button semantics. */
export function IconIndicator({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span
      role="img"
      aria-label={label}
      data-tooltip={label}
      className="grid size-7 shrink-0 place-items-center text-muted-foreground touch:min-h-11 touch:min-w-11"
    >
      {children}
    </span>
  );
}
