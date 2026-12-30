import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import {
  stepsOfCheck,
  type MergeBatchRecord,
  type MergeCheckRun,
} from "../../../contracts/worktrees/merge-queue-history";
import { countOf, useNow } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { formatElapsed } from "../ui/loading-state";
import { MetaList } from "../ui/meta-list";
import { ProgressBar } from "../ui/progress-bar";
import { MergeCheckFailure } from "./merge-check-failure";
import { resultLabels } from "./merge-check-labels";
import { MergeCheckSteps } from "./merge-check-steps";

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
  current = false,
}: {
  /** More than one if some of its steps ran beside each other. */
  runs: readonly [MergeCheckRun, ...MergeCheckRun[]];
  batch: MergeBatchRecord;
  current?: boolean;
}) {
  const { projectCatalogStore } = useStore(RootStore);
  const [check] = runs;
  const [showDecisions, setShowDecisions] = useState(false);
  const over = !current;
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
  const passed = steps.filter(({ status }) => status === "passed").length;
  const kept = steps.filter(({ status }) => status === "kept").length;
  const failed = steps.filter(({ status }) => status === "failed").length;
  const decisions = runs.flatMap((run) => run.decisions ?? []);
  const subject = {
    batch: check.retry ? "Only the failed tests, once more" : "All sessions together",
    target: `${batch.targetBranch} without them`,
    part: `${countOf(check.sessionIds.length, "session")}, to find what fails`,
  }[check.of];
  return (
    <section aria-label={`Check of ${subject}`} className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-sm">
        {(!running || check.retry || check.of !== "batch") && (
          <h3 className="font-medium">{subject}</h3>
        )}
        <MetaList
          className="text-foreground/80 tabular-nums"
          items={[
            running && steps.length > 0 && (
              <span className="font-medium text-foreground">
                {passed} of {countOf(steps.length - kept, "step")} passed
              </span>
            ),
            running && kept > 0 && `${kept} kept`,
            running && failed > 0 && (
              <span className="font-medium text-destructive">{failed} failed</span>
            ),
            result && resultLabels[result],
            running ? `${formatElapsed(elapsed)} elapsed` : formatElapsed(elapsed),
            estimate && <span title={estimate.source}>{estimate.text}</span>,
            check.slept && `Mac slept ${formatElapsed(check.slept)}`,
            batch.projectPaths.length > 1 && projectCatalogStore.nameForPath(check.projectPath),
            check.commit && <code className="font-mono text-xs">{check.commit.slice(0, 9)}</code>,
          ]}
        />
      </div>
      {estimate && (
        <ProgressBar value={estimate.portion} label="Estimated progress" text={estimate.text} />
      )}
      <MergeCheckSteps steps={steps} now={now} />
      {runs.map(
        ({ id, failedTests, error }) =>
          (failedTests || error) && (
            <div key={id} className="grid gap-0.5 text-xs">
              {failedTests && <MergeCheckFailure tests={failedTests} />}
              {error && <p className="wrap-anywhere text-muted-foreground">{error}</p>}
            </div>
          ),
      )}
      {running && decisions.length > 0 && (
        <DisclosureTrigger
          className="min-h-7"
          title="Steps not repeated in full"
          chevronPosition="start"
          open={showDecisions}
          onClick={() => setShowDecisions(!showDecisions)}
        />
      )}
      {decisions.length > 0 && (!running || showDecisions) && (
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
    </section>
  );
});
