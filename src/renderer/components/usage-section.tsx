import { type ReactNode, useId } from "react";
import { cn } from "../lib/utils";
import { HelpTip } from "./ui/help-tip";

/** The only surface on the usage pages. */
export const usageCardClassName = "min-w-0 rounded-lg border border-border/80 bg-card";

/** One titled card of a usage page. */
export function UsageSection({
  title,
  help,
  actions,
  className,
  children,
}: {
  title: string;
  help?: string;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={cn(usageCardClassName, "flex flex-col p-5 phone:p-4", className)}
    >
      <header className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-1">
          <h3 id={titleId} className="min-w-0 break-words text-sm font-semibold">
            {title}
          </h3>
          {help && <HelpTip subject={title} text={help} />}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}
