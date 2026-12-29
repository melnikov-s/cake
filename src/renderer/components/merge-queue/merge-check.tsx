import { observer, useStore } from "r-state-tree/react";
import {
  stepsOfCheck,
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
import {
  MergeCheckOutput,
  MergeCheckOutputButton,
  MergeCheckOutputText,
} from "./merge-check-output";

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

/** What is left of a check, by how long the same commands took before. */
function estimateOf(runs: readonly MergeCheckRun[], now: number, elapsed: number) {
  // Nothing says yet how long the steps after this run take.
  if (!runs.length || runs.some((run) => run.next)) return undefined;
  const estimates = runs.flatMap(({ estimate, startedAt }) =>
    estimate ? [{ ...estimate, left: estimate.duration - (now - startedAt) }] : [],
  );
  if (estimates.length < runs.length) return undefined;
  const { duration, runs: earlier, left } = estimates.reduce((a, b) => (b.left > a.left ? b : a));
  const usual = Math.max(1, Math.round(duration / 60_000));
  return {
    portion: left <= 0 ? 1 : elapsed / (elapsed + left),
    text:
      left <= 0
        ? `Longer than the usual ${usual} min`
        : `About ${Math.ceil(left / 60_000)} min left`,
    source: `Estimated from ${countOf(earlier, "earlier check")}`,
  };
}

/** How a check went, by the last run of each of its commands. Undefined while it goes on. */
function resultOf(runs: readonly MergeCheckRun[], over: boolean) {
  const last = [...new Map(runs.map((run) => [run.command, run])).values()];
  if (last.some(({ result }) => result === undefined)) return undefined;
  if (!over && last.at(-1)?.next && last.at(-1)?.result === "passed") return undefined;
  const failed =
    last.find(({ result }) => result === "exit") ?? last.find(({ result }) => result !== "passed");
  return failed?.result ?? "passed";
}

/** One check of a commit: what it tests, its commands, and how each went. */
export const MergeCheck = observer(function MergeCheck({
  runs,
  batch,
}: {
  /** More than one if some of its steps ran beside each other. */
  runs: readonly [MergeCheckRun, ...MergeCheckRun[]];
  batch: MergeBatchRecord;
}) {
  const { projectCatalogStore } = useStore(RootStore);
  const [check] = runs;
  const over = batch.endedAt !== undefined;
  const result = resultOf(runs, over);
  const running = result === undefined;
  const now = useNow(running);
  const startedAt = Math.min(...runs.map((run) => run.startedAt));
  const elapsed =
    (running ? now : Math.max(...runs.map((run) => run.endedAt ?? startedAt))) - startedAt;
  const steps = stepsOfCheck(runs, over);
  const estimate = running
    ? estimateOf(
        runs.filter((run) => run.endedAt === undefined),
        now,
        elapsed,
      )
    : undefined;
  const separate = steps.some((step) => step.run);
  const decisions = runs.flatMap((run) => run.decisions ?? []);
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
            result && resultLabels[result],
            formatElapsed(elapsed),
            check.slept && `Mac slept ${formatElapsed(check.slept)}`,
            estimate && <span title={estimate.source}>{estimate.text}</span>,
          ]}
        />
      </div>
      {(running || result !== "passed") &&
        (steps.length ? (
          <ol
            aria-label="Check steps"
            className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2 phone:grid-cols-1"
          >
            {steps.map(({ command, status, startedAt, endedAt, run }, index) => (
              <li
                key={index}
                data-status={status}
                className="grid min-w-0 content-start gap-1 rounded-md border border-hairline-subtle px-2.5 py-2 text-xs"
              >
                <code className="truncate font-mono" title={command}>
                  {command}
                </code>
                <span className="flex items-center gap-2 text-muted-foreground tabular-nums">
                  <StatusDot status={stepDots[status]} />
                  {run?.result ? resultLabels[run.result] : stepLabels[status]}
                  {startedAt !== undefined && (
                    <span>{formatElapsed((endedAt ?? now) - startedAt)}</span>
                  )}
                </span>
                {run && <MergeCheckOutputButton check={run} of={command} />}
              </li>
            ))}
          </ol>
        ) : (
          <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {check.command}
          </code>
        ))}
      {decisions.length > 0 && (
        <ul aria-label="Not repeated completely" className="grid gap-1 text-xs">
          {decisions.map(({ step, from, command, reason }) => (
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
      {runs.map(
        ({ id, failedTests, error }) =>
          (failedTests || error) && (
            <div key={id} className="grid gap-0.5 text-xs">
              <MergeCheckFailure tests={failedTests} command={undefined} />
              {error && <p className="wrap-anywhere text-muted-foreground">{error}</p>}
            </div>
          ),
      )}
      {/* The other steps have their buttons in their own boxes. */}
      {(!separate || check.next) && <MergeCheckOutput check={check} />}
      {steps.map(
        ({ command, run }) => run && <MergeCheckOutputText key={run.id} check={run} of={command} />,
      )}
    </section>
  );
});
