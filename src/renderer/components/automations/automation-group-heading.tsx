import type { ReactNode } from "react";

export function AutomationGroupHeading({
  label,
  icon,
  count,
}: {
  label: string;
  icon?: ReactNode;
  count: number;
}) {
  return (
    <h3
      aria-label={label}
      className="flex min-h-7 items-center gap-2 text-xs font-medium text-muted-foreground"
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      <span aria-hidden="true" className="font-normal tabular-nums text-muted-foreground/70">
        {count}
      </span>
    </h3>
  );
}
