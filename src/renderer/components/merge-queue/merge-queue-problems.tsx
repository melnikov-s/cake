import { observer, useStore } from "r-state-tree/react";
import { failedCommand } from "../../../contracts/worktrees/merge-queue-history";
import { mergeStopText } from "../../../contracts/worktrees/merge-stop-text";
import { mergeManagerProblem, mergeQueueProblem } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { MergeCheckFailure } from "./merge-check-failure";
import { MergeCheckOutput } from "./merge-check-output";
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
  const { problem } = queue;
  // A stop that somebody wanted is explained too, but it is no problem.
  const wanted = problem !== undefined && mergeQueueProblem(queue) === undefined;
  const managers = queue.managers?.filter((manager) => manager.problem) ?? [];
  const abandoned = store.abandoned(projectPath);
  if (!problem && !managers.length && !abandoned.length) return null;
  const checks = [problem?.checkId, ...(problem?.otherCheckIds ?? [])].flatMap(
    (id) => store.check(projectPath, id) ?? [],
  );
  const titleOf = (sessionId: string) =>
    root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session";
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
        <Callout variant={wanted ? "default" : "error"}>
          {!wanted && <p className="font-medium">{problem.summary}</p>}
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
      {checks.map((check) => {
        const command = failedCommand(check);
        const step = checks.length > 1 ? command : undefined;
        return (
          <section
            key={check.id}
            aria-label={step ? `Failed check: ${step}` : "Failed check"}
            className="grid min-w-0 gap-1 text-xs"
          >
            <MergeCheckFailure tests={check.failedTests} command={command} />
            <code className="font-mono wrap-anywhere text-muted-foreground">{check.logPath}</code>
            <MergeCheckOutput check={check} of={step} />
          </section>
        );
      })}
      {/* The history has forgotten the check. */}
      {!checks.length && problem?.output && (
        <pre className="max-h-80 overflow-auto rounded-md bg-muted/65 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {problem.output}
        </pre>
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
