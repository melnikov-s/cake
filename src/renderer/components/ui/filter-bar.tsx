import { cn } from "@/lib/utils";
import { Button } from "./button";

export interface FilterBarItem<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly count?: number;
}

/** One-of-many list filters, each with an optional count. The active one is raised. */
export function FilterBar<T extends string>({
  label,
  items,
  value,
  onValueChange,
  className,
}: {
  label: string;
  items: readonly FilterBarItem<T>[];
  value: T;
  onValueChange(value: T): void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("flex flex-wrap items-center gap-0.5", className)}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <Button
            key={item.id}
            variant="ghost"
            size="sm"
            aria-pressed={active}
            className={cn(
              "h-6 shrink-0 gap-1 rounded-md border px-1.5 text-xs transition-colors",
              active
                ? "border-hairline bg-card font-semibold text-foreground shadow-2xs hover:bg-card"
                : "border-transparent font-normal text-muted-foreground hover:bg-foreground/[0.055] hover:text-foreground",
            )}
            onClick={() => onValueChange(item.id)}
          >
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span className="tabular-nums text-muted-foreground">{item.count}</span>
            )}
          </Button>
        );
      })}
    </div>
  );
}
