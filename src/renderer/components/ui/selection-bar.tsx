import type { ReactNode } from "react";
import { Button } from "./button";
import { ChevronIcon } from "./icons";

/** Compact selection context, outside the content's scroll region. */
export function SelectionBar({
  leading,
  action,
  label,
  status,
  title,
  onClear,
  clearLabel,
  disabled,
}: {
  /** What the selection belongs to, before its label. */
  leading?: ReactNode;
  action?: ReactNode;
  label: string;
  /** Compact state of the selection, shown just before its title. */
  status?: ReactNode;
  title: string;
  onClear(): void;
  clearLabel: string;
  disabled?: boolean;
}) {
  return (
    <div
      data-slot="selection-bar"
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-border/65 px-3 py-0.5 text-xs"
    >
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 gap-1 text-xs touch:min-h-11"
        disabled={disabled}
        onClick={onClear}
      >
        <ChevronIcon className="size-3 rotate-90" />
        {clearLabel}
      </Button>
      {leading}
      {/* A phone has no room for both on one line. The selection then wraps as a whole. */}
      <div className="contents phone:flex phone:min-w-0 phone:flex-1 phone:basis-56 phone:items-center phone:gap-2">
        <span className="shrink-0 text-muted-foreground">{label}</span>
        {status}
        <span className="min-w-0 flex-1 basis-20 truncate" data-tooltip={title}>
          {title}
        </span>
        {action}
      </div>
    </div>
  );
}
