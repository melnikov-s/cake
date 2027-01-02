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
import { MergeCheckFailure } from "./merge-check-failure";
import { stepLabel } from "./merge-check-labels";
import { MergeCheckLog } from "./merge-check-log";
import { describedTooltip } from "../ui/tooltip";

const stepDots = {
  waiting: "stopped",
  running: "running",
  passed: "success",
  failed: "failed",
  stopped: "stopped",
  "not-run": "stopped",
  kept: "success",
} satisfies Record<CheckStepStatus, StatusDotProps["status"]>;

/** What a step said about itself, and what failed in it. */
const StepFindings = observer(function StepFindings({
  step: { report, run, last },
}: {
  step: CheckStep;
}) {
  const links = useMarkdownLinkActions();
  const failedTests = last ? run?.failedTests : undefined;
  // With failed tests the error is one of theirs, so it waits in the log.
  const error = last && !failedTests ? run?.error : undefined;
  const link = report?.link;
  if (!failedTests && !error && !report?.status && !link) return null;
  return (
    <div className="grid min-w-0 gap-1.5 px-3 pb-2.5 text-xs leading-relaxed">
      {failedTests && <MergeCheckFailure tests={failedTests} />}
      {error && <p className="font-mono wrap-anywhere">{error}</p>}
      {(report?.status || link) && (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          {report?.status && (
            <span className="min-w-0 wrap-anywhere text-muted-foreground">{report.status}</span>
          )}
          {link && (
            <Button
              size="sm"
              variant="outline"
              {...describedTooltip(link.url)}
              onClick={() => links?.openExternalUrl(link.url)}
            >
              {link.name}
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

/** Steps of a check. Each has all that is known about it, and opens its own log in its place. */
export const MergeCheckSteps = observer(function MergeCheckSteps({
  steps,
  now,
  label = "Check steps",
  explained = false,
}: {
  steps: ReadonlyArray<CheckStep>;
  now: number;
  label?: string;
  /** The heading above already has the color for what went wrong. */
  explained?: boolean;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const id = useId();
  return (
    <ol
      aria-label={label}
      className="@container grid min-w-0 divide-y divide-hairline-subtle rounded-md border border-hairline"
    >
      {steps.map((step) => {
        const { key, command, status, startedAt, endedAt } = step;
        const open = key === store.openStep?.key;
        const log = status === "running" ? "Live log" : status === "failed" ? "Log" : undefined;
        return (
          <li key={key} className="min-w-0">
            <Button
              variant="ghost"
              iconSize="inline"
              className="grid h-auto min-h-8 w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 px-3 py-1 text-left font-normal whitespace-normal text-foreground @min-[30rem]:grid-cols-[minmax(0,1fr)_10rem_5rem]"
              data-tooltip={command}
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              onClick={() => store.toggleStep(key)}
            >
              <code className={cn("font-mono wrap-anywhere", !open && "line-clamp-2")}>
                {command}
              </code>{" "}
              <span className="flex min-w-0 items-center gap-2 text-foreground/85 tabular-nums">
                {!explained && <StatusDot status={stepDots[status]} />}
                <span className="truncate">{stepLabel(step)}</span>
                {startedAt !== undefined && (
                  <span className="ml-auto whitespace-nowrap">
                    {" "}
                    {formatElapsed((endedAt ?? now) - startedAt)}
                  </span>
                )}
              </span>
              <span className="flex items-center justify-end gap-1.5 text-xs font-medium">
                {log && ` ${log}`}
                <ChevronIcon
                  className={cn(
                    "shrink-0 text-muted-foreground transition-transform",
                    open && "rotate-180",
                  )}
                />
              </span>
            </Button>
            <StepFindings step={step} />
            {open && (
              <div id={id} className="min-w-0 px-2 pb-2">
                <MergeCheckLog key={key} step={step} now={now} />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
});
