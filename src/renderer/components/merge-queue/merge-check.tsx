import { observer, useStore } from "r-state-tree/react";
import {
  checkSteps,
  type CheckStepStatus,
  type MergeBatchRecord,
  type MergeCheckRun,
} from "../../../contracts/worktrees/merge-queue-history";
import { countOf, useNow } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { formatElapsed } from "../ui/loading-state";
import { MetaList } from "../ui/meta-list";
import { ProgressBar } from "../ui/progress-bar";
import { StatusDot, type StatusDotProps } from "../ui/status-dot";
import { MergeCheckFailure } from "./merge-check-failure";
import { MergeCheckOutput } from "./merge-check-output";

const stepLabels = {
  waiting: "Waiting",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  stopped: "Stopped",
  "not-run": "Not run",
} satisfies Record<CheckStepStatus, string>;
const stepDots = {
  waiting: "stopped",
  running: "running",
  passed: "success",
  failed: "failed",
  stopped: "stopped",
  "not-run": "stopped",
} satisfies Record<CheckStepStatus, StatusDotProps["status"]>;
const resultLabels = {
  passed: "Passed",
  exit: "Failed",
  crash: "Crashed",
  timeout: "Ran out of time",
  sleep: "Failed, and the Mac slept",
  start: "Could not start",
  stopped: "Stopped",
} satisfies Record<NonNullable<MergeCheckRun["result"]>, string>;

/** What is left of a check, by how long the same command took before. */
function estimateOf({ estimate }: MergeCheckRun, elapsed: number) {
  if (!estimate) return undefined;
  const { duration, runs } = estimate;
  const minutes = Math.ceil((duration - elapsed) / 60_000);
  const usual = Math.max(1, Math.round(duration / 60_000));
  return {
    portion: Math.min(1, elapsed / duration),
    text: elapsed >= duration ? `Longer than the usual ${usual} min` : `About ${minutes} min left`,
    source: `Estimated from ${countOf(runs, "earlier check")}`,
  };
}

/** One run of the check command: what it tests, its commands, and how it went. */
export const MergeCheck = observer(function MergeCheck({
  check,
  batch,
}: {
  check: MergeCheckRun;
  batch: MergeBatchRecord;
}) {
  const { projectCatalogStore } = useStore(RootStore);
  const running = check.endedAt === undefined;
  const now = useNow(running);
  const elapsed = (check.endedAt ?? now) - check.startedAt;
  const steps = checkSteps(check);
  const estimate = running ? estimateOf(check, elapsed) : undefined;
  const subject = {
    batch: check.retry ? "Only the failed tests, once more" : "All sessions together",
    target: `${batch.targetBranch} without them`,
    part: `${countOf(check.sessionIds.length, "session")}, to find what fails`,
  }[check.of];
  return (
    <section aria-label={`Check of ${subject}`} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 text-xs">
        <h3 className="font-medium">{subject}</h3>
        <MetaList
          className="text-muted-foreground tabular-nums"
          items={[
            batch.projectPaths.length > 1 && projectCatalogStore.nameForPath(check.projectPath),
            check.commit && <code className="font-mono">{check.commit.slice(0, 9)}</code>,
            check.result && resultLabels[check.result],
            formatElapsed(elapsed),
            check.slept && `Mac slept ${formatElapsed(check.slept)}`,
            estimate && <span title={estimate.source}>{estimate.text}</span>,
          ]}
        />
      </div>
      {(running || check.result !== "passed") &&
        (steps.length ? (
          <ol
            aria-label="Check steps"
            className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2 phone:grid-cols-1"
          >
            {steps.map(({ command, status, startedAt, endedAt }, index) => (
              <li
                key={index}
                data-status={status}
                className="grid min-w-0 gap-1 rounded-md border border-hairline-subtle px-2.5 py-2 text-xs"
              >
                <code className="truncate font-mono" title={command}>
                  {command}
                </code>
                <span className="flex items-center gap-2 text-muted-foreground tabular-nums">
                  <StatusDot status={stepDots[status]} />
                  {stepLabels[status]}
                  {startedAt !== undefined && (
                    <span>{formatElapsed((endedAt ?? now) - startedAt)}</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {check.command}
          </code>
        ))}
      {check.decisions && (
        <ul aria-label="Not repeated completely" className="grid gap-1 text-xs">
          {check.decisions.map(({ step, from, command, reason }) => (
            <li key={step} className="leading-relaxed wrap-anywhere">
              {command === undefined ? "Kept " : "Ran only a part of "}
              <code className="font-mono">{step}</code>, counted from{" "}
              <code className="font-mono">{from.slice(0, 9)}</code>:{" "}
              <span className="text-muted-foreground">{reason}</span>
            </li>
          ))}
        </ul>
      )}
      {estimate && (
        <ProgressBar value={estimate.portion} label="Estimated progress" text={estimate.text} />
      )}
      {(check.failedTests || check.error) && (
        <div className="grid gap-0.5 text-xs">
          <MergeCheckFailure tests={check.failedTests} command={undefined} />
          {check.error && <p className="wrap-anywhere text-muted-foreground">{check.error}</p>}
        </div>
      )}
      <MergeCheckOutput check={check} />
    </section>
  );
});
