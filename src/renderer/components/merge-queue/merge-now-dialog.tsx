import { observer, useStore } from "r-state-tree/react";
import { countOf } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../ui/dialog";
import { MergeCheckSkipped } from "./merge-check-skipped";

/** Says what of the check is skipped before work merges without waiting for it. */
export const MergeNowDialog = observer(function MergeNowDialog({
  projectPath,
}: {
  projectPath: string;
}) {
  const root = useStore(RootStore);
  const store = root.mergeQueueStore;
  const { mergingNow } = store;
  if (!mergingNow) return null;
  const review = store.mergeNowReview(projectPath);
  const { moved } = mergingNow;
  const waits = "sessionIds" in mergingNow.work;
  const merging = store.isPending("merge-now");
  const titleOf = (sessionId: string) =>
    root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session";
  const short = (commit: string) => <code className="font-mono">{commit.slice(0, 9)}</code>;
  return (
    <DialogBackdrop
      aria-labelledby="merge-now-title"
      aria-describedby="merge-now-description"
      onClose={() => store.dropMergeNow()}
    >
      <DialogContent>
        <DialogTitle id="merge-now-title">
          {review ? `Merge ${countOf(review.count, "session")} now` : "Nothing left to merge"}
        </DialogTitle>
        <DialogDescription id="merge-now-description" className="mt-2">
          {!review
            ? "This work has merged or left the queue."
            : waits
              ? "No step of the check has run on this work as it would merge."
              : review.skipped.length
                ? "The check has not passed. These steps are skipped:"
                : "Every step of the check has passed."}
        </DialogDescription>
        {review && (
          <div className="mt-3 grid max-h-[50dvh] gap-3 overflow-y-auto text-xs">
            {waits && review.skipped.length > 0 && <p>When this work was last checked together:</p>}
            {review.skipped.length > 0 && <MergeCheckSkipped steps={review.skipped} />}
            {review.holds.length > 0 && (
              <section aria-label="Work on hold" className="grid gap-1">
                <h3 className="font-medium">On hold. Merging now overrides this:</h3>
                <ul className="grid gap-1">
                  {review.holds.map(({ sessionId, reason }) => (
                    <li key={sessionId} className="wrap-anywhere">
                      {titleOf(sessionId)}: {reason ?? "no reason given"}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {review.repair && (
              <p className="wrap-anywhere">
                {review.repair.missing.length
                  ? `The repair of the last batch is not included, because it was made together with ${review.repair.missing.map(({ title }) => `“${title}”`).join(", ")}. ${review.leaves ? "It stays with the rest" : "Select that too to include it"}: `
                  : "Includes the repair that was handed over: "}
                {review.repair.reason}
              </p>
            )}
            {review.repairing && (
              <p>The agent stops. A repair that it has not handed over is not included.</p>
            )}
            {waits && store.queue(projectPath).activity && (
              <p>
                {review.leaves
                  ? "The batch that runs now goes on with the rest and has to check again afterwards."
                  : "The batch that runs now has to check again afterwards."}
              </p>
            )}
            {moved && (
              <Callout variant="warning">
                {moved.targetBranch} has moved from {short(moved.from)} to {short(moved.target)}{" "}
                since this work was combined. Nothing was merged. If you go on, it merges with the
                new commits, and nothing has checked them together.
              </Callout>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={merging} onClick={() => store.dropMergeNow()}>
            {review ? "Cancel" : "Close"}
          </Button>
          {review && (
            <Button
              disabled={merging}
              aria-busy={merging}
              onClick={() => void store.mergeNow(projectPath)}
            >
              {moved ? `Merge with new ${moved.targetBranch}` : "Merge now"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
