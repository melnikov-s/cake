import { useId, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { MergeQueueProblem as Problem } from "../../../contracts/worktrees/merge-queue-history";
import type { MergeQueueWorker } from "../../../contracts/worktrees/merge-queue-work";
import {
  managerGoneProblem,
  mergedText,
  mergeStopText,
  type MergeQueueRestart,
} from "../../../contracts/worktrees/merge-stop-text";
import { RootStore } from "../../stores/RootStore";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { StatusDot, type StatusDotProps } from "../ui/status-dot";
import { MergeCheckSteps } from "./merge-check-steps";
import { Elapsed } from "./merge-queue-elapsed";
import { MergeQueueSession } from "./merge-queue-session";

/**
 * One problem of the queue, in the order in which the user asks about it: who acts next, what
 * failed, why, and the rest on demand. The heading above says what it is, unless it has a `title`.
 */
const MergeQueueProblem = observer(function MergeQueueProblem({
  projectPath,
  problem,
  restart,
  repairs = [],
  title,
  status,
  wanted = false,
}: {
  projectPath: string;
  problem: Problem;
  /** Undefined if the queue goes on without it. */
  restart?: MergeQueueRestart;
  repairs?: ReadonlyArray<MergeQueueWorker>;
  title?: string | undefined;
  /** Without one if the view's heading has the color. */
  status?: StatusDotProps["status"] | undefined;
  /** Somebody stopped the queue, so there is nothing to explain at first sight. */
  wanted?: boolean;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const steps = store.lastSteps(
    projectPath,
    [problem.checkId, ...(problem.otherCheckIds ?? [])].flatMap((id) => id ?? []),
  );
  const text =
    restart && mergeStopText(problem, { waiting: [], restart, repairing: repairs.length });
  const [first, ...others] = problem.detail.split("\n\n");
  const [why, how] = text ? [first, others] : [problem.detail, []];
  // Without the check itself, its failure in words is all there is.
  const failure = steps.length ? undefined : problem.failure;
  const details = [wanted && why, ...how].filter((part): part is string => Boolean(part));
  const output = steps.length ? undefined : problem.output;
  const paragraph = "text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere";
  return (
    <section
      aria-label={title === undefined ? "Problem" : undefined}
      aria-labelledby={title === undefined ? undefined : titleId}
      className="grid min-w-0 gap-3"
    >
      <div className="grid gap-1">
        {title !== undefined && (
          <h2
            id={titleId}
            className="flex items-center gap-2 text-base font-semibold tracking-tight"
          >
            {status && <StatusDot status={status} />}
            {title}
          </h2>
        )}
        {title !== undefined && restart && problem.merged && (
          <p className="text-sm text-foreground/80">{mergedText(problem.merged)}</p>
        )}
        {text && <p className={paragraph}>{text.handled ?? text.next}</p>}
      </div>
      {repairs.length > 0 && (
        <ul aria-label="Active repair">
          {repairs.map(({ sessionId, task, note, since }) => (
            <MergeQueueSession
              key={sessionId}
              sessionId={sessionId}
              facts={[<Elapsed key="elapsed" start={since} />]}
              note={note !== undefined && note !== task ? note : undefined}
              live
            />
          ))}
        </ul>
      )}
      {failure && <p className={paragraph}>{failure}</p>}
      {steps.length > 0 && (
        // The queue has stopped, so none of them runs.
        <MergeCheckSteps label="Failed steps" steps={steps} now={0} explained />
      )}
      {!wanted && why && <p className={`${paragraph} text-foreground/80`}>{why}</p>}
      {(details.length > 0 || output) && (
        <div className="grid min-w-0 gap-2">
          <DisclosureTrigger
            className="min-h-7 text-sm text-foreground/80 hover:text-foreground"
            chevronPosition="start"
            title="Details"
            open={open}
            onClick={() => setOpen(!open)}
          />
          {open && (
            <div className="grid min-w-0 gap-2 pl-5">
              {details.map((part) => (
                <p key={part} className={`${paragraph} text-foreground/80`}>
                  {part}
                </p>
              ))}
              {output && (
                <pre className="max-h-80 overflow-auto rounded-md bg-muted/65 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
                  {output}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
});

/** Everything that keeps work from merging. The first one can be what the view's heading says. */
export const MergeQueueProblems = observer(function MergeQueueProblems({
  projectPath,
  heading,
}: {
  projectPath: string;
  heading: string;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const { activity, problem, notMerged, managers = [] } = store.queue(projectPath);
  const standstill = store.standstill(projectPath);
  return (
    <>
      {standstill && (
        <MergeQueueProblem
          key={standstill.problem.checkId}
          projectPath={projectPath}
          problem={standstill.problem}
          restart={store.restart(projectPath)}
          repairs={standstill.repairs}
          title={standstill.headline === heading ? undefined : standstill.headline}
          status={
            standstill.wanted ? "stopped" : !problem ? "attention" : activity ? undefined : "failed"
          }
          wanted={standstill.wanted}
        />
      )}
      {notMerged && (
        <MergeQueueProblem
          projectPath={projectPath}
          problem={notMerged}
          title={notMerged.summary}
          status="failed"
        />
      )}
      {managers.map(({ projectPath: path, problem }) => {
        if (!problem) return null;
        const { merged: _merged, ...gone } = managerGoneProblem(problem);
        return (
          <MergeQueueProblem
            key={path}
            projectPath={projectPath}
            problem={gone}
            restart="manager"
            title={gone.summary}
            status="failed"
          />
        );
      })}
    </>
  );
});
