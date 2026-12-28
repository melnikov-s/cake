import { observer, useStore } from "r-state-tree/react";
import { mergeQueueProblem } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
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
  const members = queue.sessions.filter((session) => session.inBatch);
  return (
    <MergeQueueSection
      title="Checking now"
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
      <ul>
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
          {batch.checks.toReversed().map((check) => (
            <MergeCheck key={check.id} check={check} batch={batch} />
          ))}
        </div>
      )}
    </MergeQueueSection>
  );
});
