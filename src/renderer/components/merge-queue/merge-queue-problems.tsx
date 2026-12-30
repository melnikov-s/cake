import { observer, useStore } from "r-state-tree/react";
import { mergeStopText } from "../../../contracts/worktrees/merge-stop-text";
import { mergeManagerProblem, mergeQueueProblem } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { MergeCheckFailure } from "./merge-check-failure";
import { MergeCheckSteps } from "./merge-check-steps";
import { MergeQueueSection } from "./merge-queue-section";
import { MergeQueueSession } from "./merge-queue-session";

/** Why nothing merges, whom it is about, and who repairs it. Absent while there is no problem. */
export const MergeQueueProblems = observer(function MergeQueueProblems({
  projectPath,
}: {
  projectPath: string;
}) {
  const root = useStore(RootStore);
  const store = root.mergeQueueStore;
  const queue = store.queue(projectPath);
  const problem = queue.problem ?? queue.paused;
  const paused = problem !== undefined && problem === queue.paused;
  // A stop that somebody wanted is explained too, but it is no problem.
  const wanted = !paused && problem !== undefined && mergeQueueProblem(queue) === undefined;
  const managers = queue.managers?.filter((manager) => manager.problem) ?? [];
  const abandoned = store.abandoned(projectPath);
  const { notMerged } = queue;
  if (!problem && !notMerged && !managers.length && !abandoned.length) return null;
  const checks = [problem?.checkId, ...(problem?.otherCheckIds ?? [])].flatMap(
    (id) => store.check(projectPath, id) ?? [],
  );
  const titleOf = (sessionId: string) =>
    root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session";
  const failedSteps = store.lastSteps(
    projectPath,
    checks.map(({ id }) => id),
  );
  const repairs = store
    .workers(projectPath)
    .filter((worker) => worker.role === "repair-target" || worker.role === "repair-batch");
  const nobodyWaits = !store.waiting(projectPath).some((session) => !session.held);
  const text =
    problem &&
    mergeStopText(problem, {
      waiting: queue.sessions.flatMap(({ sessionId, held }) => (held ? [] : [titleOf(sessionId)])),
      restart: store.restart(projectPath),
      repairing: repairs.map(({ sessionId }) => titleOf(sessionId)),
    });
  return (
    <MergeQueueSection
      title={wanted && !managers.length && !abandoned.length ? "Why it stopped" : "Problems"}
    >
      {problem && (
        <Callout variant={wanted ? "default" : paused ? "warning" : "error"}>
          {!wanted && (
            <p className="font-medium">
              {paused
                ? `Paused: ${problem.summary[0]!.toLowerCase()}${problem.summary.slice(1)}`
                : problem.summary}
            </p>
          )}
          {[...problem.detail.split("\n\n"), text?.work, text?.next].filter(Boolean).map((part) => (
            <p key={part} className="whitespace-pre-wrap wrap-anywhere">
              {part}
            </p>
          ))}
          {!wanted && queue.activity === undefined && (
            <div className="pt-1">
              <Button
                size="sm"
                variant="outline"
                disabled={nobodyWaits || store.isPending("start")}
                onClick={() => {
                  store.select(
                    store.selection(projectPath).map(({ sessionId }) => sessionId),
                    false,
                  );
                  void store.start(projectPath);
                }}
              >
                Start again
              </Button>
            </div>
          )}
        </Callout>
      )}
      {checks.map(
        ({ id, failedTests }) =>
          failedTests && (
            <div key={id} className="text-xs">
              <MergeCheckFailure tests={failedTests} />
            </div>
          ),
      )}
      {failedSteps.length > 0 && (
        // The queue has stopped, so none of them runs.
        <MergeCheckSteps label="Failed steps" steps={failedSteps} now={0} />
      )}
      {/* The history has forgotten the check. */}
      {!checks.length && problem?.output && (
        <pre className="max-h-80 overflow-auto rounded-md bg-muted/65 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {problem.output}
        </pre>
      )}
      {notMerged && (
        <Callout variant="warning">
          <p className="font-medium">{notMerged.summary}</p>
          {[
            ...notMerged.detail.split("\n\n"),
            mergeStopText(notMerged, { waiting: [], restart: "whoever-wants" }).work,
          ]
            .filter(Boolean)
            .map((part) => (
              <p key={part} className="whitespace-pre-wrap wrap-anywhere">
                {part}
              </p>
            ))}
        </Callout>
      )}
      {managers.map(({ projectPath: path, problem }) => (
        <Callout key={path} variant="warning">
          {mergeManagerProblem(problem!)}
        </Callout>
      ))}
      {abandoned.length > 0 && (
        <ul>
          {abandoned.map(({ sessionId, problem }) => (
            <MergeQueueSession key={sessionId} sessionId={sessionId} note={problem} live />
          ))}
        </ul>
      )}
    </MergeQueueSection>
  );
});
