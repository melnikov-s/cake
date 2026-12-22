import type { ReactNode } from "react";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { StatusDot, statusDotGapClassName } from "../ui/status-dot";
import { cn } from "@/lib/utils";

export function Reasoning({
  open,
  onToggle,
  children,
  streaming,
  hasContent = true,
  timer,
  timeline = false,
}: {
  open: boolean;
  onToggle(): void;
  children: ReactNode;
  streaming?: boolean;
  hasContent?: boolean;
  timer?: ReactNode;
  timeline?: boolean;
}) {
  const label = streaming
    ? "Thinking…"
    : hasContent
      ? "Reasoning"
      : "Reasoning details not exposed";
  return (
    <div
      className={timeline ? "min-w-0" : "rounded-xl border border-border/80 bg-muted/45 px-4 py-3"}
    >
      {hasContent ? (
        <>
          <div className="flex min-w-0 items-center justify-between gap-3">
            <DisclosureTrigger
              className={cn("flex-1", timeline && "work-log-step-trigger relative")}
              title={label}
              status={streaming ? "running" : "complete"}
              onClick={onToggle}
              open={open}
              showChevron={timeline}
              chevronPosition="inline"
            />
            {timer}
          </div>
          {open && (
            <div
              className={cn(
                "mt-3 text-sm leading-6 text-muted-foreground",
                timeline && "ps-[23px] pe-2",
              )}
            >
              {children}
            </div>
          )}
        </>
      ) : (
        <div
          className={cn(
            "flex items-center font-mono text-xs font-semibold text-foreground",
            statusDotGapClassName,
            timeline && "work-log-step-trigger relative",
          )}
          role="status"
        >
          <StatusDot status={streaming ? "running" : "complete"} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {timer}
        </div>
      )}
    </div>
  );
}
