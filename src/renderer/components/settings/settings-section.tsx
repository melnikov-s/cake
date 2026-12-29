import { type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { HelpTip } from "../ui/help-tip";
import { SettingsChangeMark } from "./settings-change-mark";

/** The one bordered surface of a settings section; rows inside are separated by hairlines. */
export function SettingsGroup({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "min-w-0 divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50",
        className,
      )}
      {...props}
    />
  );
}

/** A titled settings section. `titleId` is the settings-search scroll target. */
export function SettingsSection({
  title,
  titleId,
  help,
  actions,
  children,
  className,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title: string;
  titleId: string;
  help?: string;
  actions?: ReactNode;
}) {
  return (
    <section
      aria-labelledby={props["aria-label"] ? undefined : titleId}
      className={cn("grid min-w-0 gap-1.5", className)}
      {...props}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-0.5">
        <div className="flex items-center gap-1">
          <h3 id={titleId} className="scroll-mt-8 text-xs font-semibold text-foreground">
            {title}
          </h3>
          {help && <HelpTip subject={title} text={help} />}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden">
          <SettingsChangeMark targetId={titleId} />
          {actions}
        </div>
      </header>
      {children}
    </section>
  );
}
