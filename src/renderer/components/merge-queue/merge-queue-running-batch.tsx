import { observer, useStore } from "r-state-tree/react";
import { groupRuns } from "../../../contracts/worktrees/merge-queue-history";
import { mergeQueueProblem } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { MergeBatchRepair } from "./merge-batch-repair";
import { MergeCheck } from "./merge-check";
import { MergeQueueSection } from "./merge-queue-section";
import { MergeQueueSession } from "./merge-queue-session";

/** The batch that is being combined, checked or merged. */
export const MergeQueueRunningBatch = observer(function MergeQueueRunningBatch({
  projectPath,
}: {
  projectPath: string;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const queue = store.queue(projectPath);
  const batch = store.runningBatch(projectPath);
  if (!queue.activity) return null;
  const agent = store
    .workers(projectPath)
    .find((worker) => worker.sessionId === queue.agentSessionId);
  const members = queue.sessions.filter((session) => session.inBatch);
  return (
    <MergeQueueSection
      title={queue.activity === "repairing" ? "Repairing now" : "Checking now"}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={queue.stopping || store.isPending("stop")}
          onClick={() => void store.stop(projectPath)}
        >
          Stop
        </Button>
      }
    >
      {batch && (
        <div className="grid gap-2">
          <MergeBatchRepair batch={batch} task={agent?.task} />
        </div>
      )}
      <ul aria-label="Sessions in this batch">
        {members.map(({ sessionId }) => (
          <MergeQueueSession
            key={sessionId}
            sessionId={sessionId}
            actions={
              // A merge that Cake has to finish first cannot lose a session any more.
              !queue.stopping &&
              !mergeQueueProblem(queue) && (
                <Button size="sm" variant="ghost" onClick={() => store.askForNote([sessionId])}>
                  Send back…
                </Button>
              )
            }
          />
        ))}
      </ul>
      {batch && batch.checks.length > 0 && (
        <div className="grid gap-4 pt-2">
          {groupRuns(batch.checks)
            .toReversed()
            .map((runs) => (
              <MergeCheck key={runs[0].id} runs={runs} batch={batch} />
            ))}
        </div>
      )}
    </MergeQueueSection>
  );
});
