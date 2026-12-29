import { observer, useStore } from "r-state-tree/react";
import { failedCommand } from "../../../contracts/worktrees/merge-queue-history";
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
  const problem = mergeQueueProblem(queue);
  const managers = queue.managers?.filter((manager) => manager.problem) ?? [];
  const abandoned = store.abandoned(projectPath);
  if (!problem && !managers.length && !abandoned.length) return null;
  const check = store.check(projectPath, problem?.checkId);
  const batchCheck = store.check(projectPath, problem?.batchCheckId);
  // The rest is output, which has its own place once Cake knows the check.
  const detail = check ? problem?.detail.split("\n\n", 1)[0] : problem?.detail;
  const repairs = store
    .workers(projectPath)
    .filter((worker) => worker.role === "repair-target" || worker.role === "repair-batch");
  const nobodyWaits = !store.waiting(projectPath).some((session) => !session.held);
  return (
    <MergeQueueSection title="Problems">
      {problem && (
        <Callout variant="error">
          <p className="font-medium">{problem.summary}</p>
          <p className="whitespace-pre-wrap wrap-anywhere">{detail}</p>
          {check && !batchCheck && (
            <MergeCheckFailure tests={check.failedTests} command={failedCommand(check)} />
          )}
          {problem.cause && (
            <p>
              {repairs.length
                ? `${repairs.map(({ sessionId }) => `“${root.sessionMetadataStore.sessionTitle(sessionId) ?? "A session"}”`).join(", ")} ${repairs.length === 1 ? "is" : "are"} repairing this.`
                : "No session is assigned to repair this."}
            </p>
          )}
          {queue.activity === undefined && (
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
      {check && batchCheck
        ? [
            { subject: "With the batch", failed: batchCheck },
            { subject: "Without the batch", failed: check },
          ].map(({ subject, failed }) => (
            <section key={failed.id} aria-label={subject} className="grid min-w-0 gap-1 text-xs">
              <h3 className="font-medium">{subject}</h3>
              <MergeCheckFailure tests={failed.failedTests} command={failedCommand(failed)} />
              <code className="font-mono wrap-anywhere text-muted-foreground">
                {failed.logPath}
              </code>
              <MergeCheckOutput check={failed} />
            </section>
          ))
        : check && <MergeCheckOutput check={check} />}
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
