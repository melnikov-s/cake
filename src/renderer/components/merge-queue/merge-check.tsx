import { observer, useStore } from "r-state-tree/react";
import {
  stepsOfCheck,
  type MergeBatchRecord,
  type MergeCheckRun,
} from "../../../contracts/worktrees/merge-queue-history";
import { countOf, useNow } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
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
      <MergeCheckSteps steps={steps} now={now} />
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
              {failedTests && <MergeCheckFailure tests={failedTests} />}
              {error && <p className="wrap-anywhere text-muted-foreground">{error}</p>}
            </div>
          ),
      )}
    </section>
  );
});
