import { useLayoutEffect, useRef, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { logPathOf, type CheckStep } from "../../../contracts/worktrees/merge-queue-history";
import { RootStore } from "../../stores/RootStore";
import { HistoryEdge } from "../history-edge";
import { formatElapsed, LoadingSpinner } from "../ui/loading-state";
import { stepLabel } from "./merge-check-labels";

function outcomeOf(step: CheckStep, now: number) {
  const { run, last, startedAt, endedAt, kept } = step;
  if (kept)
    return `Did not run again. The result for ${kept.from.slice(0, 9)} still counts: ${kept.reason}`;
  if (step.status === "not-run") return "Did not run, because the check ended before this step.";
  if (startedAt === undefined) return "Has not started yet.";
  const code =
    last && run?.exitCode !== undefined && run.result !== "stopped"
      ? ` with exit code ${run.exitCode}`
      : "";
  const time = formatElapsed((endedAt ?? now) - startedAt);
  if (last && run?.result === "sleep")
    return `Failed${code} after ${time}, and the Mac slept${run.slept ? ` for about ${formatElapsed(run.slept)}` : ""}`;
  return `${stepLabel(step)}${code} ${endedAt === undefined ? "for" : "after"} ${time}`;
}

/** How one step of a check went, on which commit, its error and all of its output. */
export const MergeCheckLog = observer(function MergeCheckLog({
  step,
  now,
}: {
  step: CheckStep;
  now: number;
}) {
  const { run, position = 0 } = step;
  const logPath = run && logPathOf(run, position);
  const shared = run?.steps && run.steps.length > 1 && !run.steps[position]?.logPath;
  return (
    <section
      aria-label={`Log of ${step.command}`}
      className="grid min-w-0 gap-1.5 rounded-sm bg-muted/65 p-3 text-xs"
    >
      <p className="leading-relaxed wrap-anywhere text-muted-foreground tabular-nums">
        {outcomeOf(step, now)}
        {run?.commit && (
          <>
            {" on "}
            <code className="font-mono">{run.commit.slice(0, 9)}</code>
          </>
        )}
      </p>
      {step.last && run?.failedTests && run.error && (
        <p className="font-mono leading-relaxed wrap-anywhere">{run.error}</p>
      )}
      {run && step.startedAt !== undefined && (
        <>
          {logPath && (
            <code className="font-mono wrap-anywhere text-muted-foreground">{logPath}</code>
          )}
          {shared && logPath && (
            <p className="text-muted-foreground">
              An earlier version of Cake ran this check, with one log for all steps.
            </p>
          )}
          <Output step={step} />
        </>
      )}
    </section>
  );
});

/** Follows new lines while the step runs. Earlier output loads as the user scrolls up. */
const Output = observer(function Output({ step }: { step: CheckStep }) {
  const store = useStore(RootStore).mergeQueueStore;
  const { output, openLog } = store;
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const following = useRef(true);
  const newest = output?.parts.at(-1)?.to;
  useLayoutEffect(() => {
    if (following.current && scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [scroller, newest]);
  if (!openLog) return <p>Cake kept no log of this step.</p>;
  if (output?.observationError)
    return (
      <p role="alert" className="text-destructive">
        {output.observationError}
      </p>
    );
  const parts = output?.parts ?? [];
  const [first] = parts;
  if (!first) return <LoadingSpinner label="Loading output" />;
  if (first.missing) return <p>This log was deleted.</p>;
  // Cake leaves out a harmless warning of Node, which can be all there is.
  if (!first.from && parts.every(({ text }) => !text))
    return <p>{step.endedAt === undefined ? "No output yet." : "This step printed nothing."}</p>;
  return (
    <div
      ref={setScroller}
      tabIndex={0}
      role="region"
      aria-label={`Output of ${step.command}`}
      className="max-h-80 overflow-auto rounded-sm font-mono leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
        following.current = scrollHeight - scrollTop - clientHeight < 24;
      }}
    >
      <HistoryEdge
        side="earlier"
        scroller={scroller}
        what="earlier output"
        anchor="[data-output]"
        page={first.from || undefined}
        loading={store.loadingEarlier}
        error={store.earlierError}
        onLoad={() => void store.loadEarlierOutput()}
      />
      <pre className="whitespace-pre-wrap wrap-anywhere">
        {parts.map(({ from, text }) => (
          <span key={from} data-output>
            {text}
          </span>
        ))}
      </pre>
    </div>
  );
});
