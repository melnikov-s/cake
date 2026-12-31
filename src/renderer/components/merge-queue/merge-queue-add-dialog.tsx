import { observer, useStore } from "r-state-tree/react";
import { countOf, useNow } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../ui/dialog";
import { formatElapsed } from "../ui/loading-state";

function LostTime({ since }: { since: number }) {
  const now = useNow(true);
  return <strong className="font-medium tabular-nums">{formatElapsed(now - since)}</strong>;
}

/** Says how much checking time is lost before work joins the running batch. */
export const MergeQueueAddDialog = observer(function MergeQueueAddDialog({
  projectPath,
}: {
  projectPath: string;
}) {
  const root = useStore(RootStore);
  const store = root.mergeQueueStore;
  if (!store.adding) return null;
  const review = store.addReview(projectPath);
  const adding = store.isPending("add");
  const restarts = review && !review.repairing && review.check !== "none";
  return (
    <DialogBackdrop
      aria-labelledby="merge-queue-add-title"
      aria-describedby="merge-queue-add-description"
      onClose={() => store.dropAdding()}
    >
      <DialogContent>
        <DialogTitle id="merge-queue-add-title">
          {review
            ? `Add ${countOf(review.sessions.length, "session")} to the current batch`
            : "Nothing was added"}
        </DialogTitle>
        <DialogDescription id="merge-queue-add-description" className="mt-2">
          {!review ? (
            "This batch ended or takes no more work, or the sessions left the queue."
          ) : review.repairing ? (
            "The agent keeps working on its repair. These sessions join after that, and then the complete check runs."
          ) : review.check === "none" ? (
            "The check has not started yet, so no checking time is lost."
          ) : review.check === undefined ? (
            "The check starts again with these sessions. Cake does not know how much checking time is lost."
          ) : (
            <>
              The check starts again with these sessions. <LostTime since={review.check} /> of
              checking time is lost.
            </>
          )}
        </DialogDescription>
        {review && (
          <div className="mt-3 grid max-h-[50dvh] gap-3 overflow-y-auto text-xs">
            <ul aria-label="Sessions to add" className="grid gap-1">
              {review.sessions.map(({ sessionId }) => (
                <li key={sessionId} className="wrap-anywhere">
                  {root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session"}
                </li>
              ))}
            </ul>
            <p>A session that conflicts with this batch waits for the next one.</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={adding} onClick={() => store.dropAdding()}>
            {review ? "Cancel" : "Close"}
          </Button>
          {review && (
            <Button
              disabled={adding}
              aria-busy={adding}
              onClick={() => void store.addToBatch(projectPath)}
            >
              {restarts ? "Add and check again" : "Add to batch"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
