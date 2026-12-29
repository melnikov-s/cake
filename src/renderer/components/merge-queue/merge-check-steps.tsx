import { useId } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { CheckStep, CheckStepStatus } from "../../../contracts/worktrees/merge-queue-history";
import { cn } from "../../lib/utils";
import { RootStore } from "../../stores/RootStore";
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
  const id = useId();
  const open = steps.find((step) => step.key === store.openStep?.key);
  return (
    <>
      <ol
        aria-label={label}
        className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2 phone:grid-cols-1"
      >
        {steps.map((step) => {
          const { key, command, status, startedAt, endedAt } = step;
          return (
            <li key={key} data-status={status} className="min-w-0">
              <Button
                variant="ghost"
                iconSize="inline"
                className="grid h-auto w-full min-w-0 content-start justify-stretch gap-1 border border-hairline-subtle px-2.5 py-2 text-left font-normal aria-expanded:bg-muted/65"
                title={command}
                aria-expanded={step === open}
                aria-controls={step === open ? id : undefined}
                onClick={() => store.toggleStep(key)}
              >
                <code className="truncate font-mono text-foreground">{command}</code>{" "}
                <span className="flex items-center gap-2 tabular-nums">
                  <StatusDot status={stepDots[status]} />
                  <span className="truncate">{stepLabel(step)}</span>
                  {startedAt !== undefined && (
                    <span> {formatElapsed((endedAt ?? now) - startedAt)}</span>
                  )}
                  <ChevronIcon
                    className={cn(
                      "ml-auto shrink-0 transition-transform",
                      step === open && "rotate-180",
                    )}
                  />
                </span>
              </Button>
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
