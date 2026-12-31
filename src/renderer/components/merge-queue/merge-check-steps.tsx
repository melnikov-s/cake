import { useId } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { CheckStep, CheckStepStatus } from "../../../contracts/worktrees/merge-queue-history";
import { cn } from "../../lib/utils";
import { RootStore } from "../../stores/RootStore";
import { useMarkdownLinkActions } from "../ai-elements/markdown";
import { Button } from "../ui/button";
import { ChevronIcon } from "../ui/icons";
import { formatElapsed } from "../ui/loading-state";
import { StatusDot, type StatusDotProps } from "../ui/status-dot";
import { stepLabel } from "./merge-check-labels";
import { MergeCheckLog } from "./merge-check-log";

const stepDots = {
  waiting: "stopped",
  running: "running",
  passed: "success",
  failed: "failed",
  stopped: "stopped",
  "not-run": "stopped",
  kept: "success",
} satisfies Record<CheckStepStatus, StatusDotProps["status"]>;

/** Steps of a check. Each opens its own log under them. */
export const MergeCheckSteps = observer(function MergeCheckSteps({
  steps,
  now,
  label = "Check steps",
}: {
  steps: ReadonlyArray<CheckStep>;
  now: number;
  label?: string;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const links = useMarkdownLinkActions();
  const id = useId();
  const open = steps.find((step) => step.key === store.openStep?.key);
  return (
    <>
      <ol
        aria-label={label}
        className="@container grid min-w-0 divide-y divide-hairline-subtle rounded-md border border-hairline"
      >
        {steps.map((step) => {
          const { key, command, status, startedAt, endedAt, report } = step;
          const link = report?.link;
          const log = status === "running" ? "Live log" : status === "failed" ? "Log" : undefined;
          return (
            <li
              key={key}
              data-status={status}
              className="min-w-0 first:rounded-t-md last:rounded-b-md data-[status=running]:bg-accent/10 data-[status=failed]:bg-destructive/10"
            >
              <Button
                variant="ghost"
                iconSize="inline"
                className="grid h-auto min-h-8 w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 px-3 py-1 text-left font-normal whitespace-normal text-foreground aria-expanded:bg-muted/65 @min-[30rem]:grid-cols-[minmax(0,1fr)_10rem_6.5rem]"
                title={command}
                aria-expanded={step === open}
                aria-controls={step === open ? id : undefined}
                onClick={() => store.toggleStep(key)}
              >
                <code className="line-clamp-2 font-mono wrap-anywhere">{command}</code>{" "}
                <span className="flex min-w-0 items-center gap-2 text-foreground/85 tabular-nums">
                  <StatusDot status={stepDots[status]} />
                  <span className="truncate">{stepLabel(step)}</span>
                  {startedAt !== undefined && (
                    <span className="ml-auto"> {formatElapsed((endedAt ?? now) - startedAt)}</span>
                  )}
                </span>
                <span className="flex items-center justify-end gap-1.5 text-xs font-medium">
                  {log && ` ${log}`}
                  <ChevronIcon
                    className={cn(
                      "shrink-0 text-muted-foreground transition-transform",
                      step === open && "rotate-180",
                    )}
                  />
                </span>
              </Button>
              {(report?.status || link) && (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 pb-2 text-xs">
                  {report?.status && (
                    <span className="min-w-0 wrap-anywhere text-foreground/85">
                      {report.status}
                    </span>
                  )}
                  {link && (
                    <Button
                      size="sm"
                      variant="outline"
                      title={link.url}
                      onClick={() => links?.openExternalUrl(link.url)}
                    >
                      {link.name}
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {open && (
        <div id={id} className="min-w-0">
          <MergeCheckLog key={open.key} step={open} now={now} />
        </div>
      )}
    </>
  );
});
