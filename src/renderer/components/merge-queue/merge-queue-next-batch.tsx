import { useEffect, useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import { mergeQueueProblem } from "../../lib/merge-queue-status";
import { landingHoldLabel } from "../../lib/session-wait";
import { shortDateTime } from "../../lib/short-date-time";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MergeQueueSection } from "./merge-queue-section";
import { MergeQueueSession } from "./merge-queue-session";

/** Finished work in the order it joined, and what the user can decide about it. */
export const MergeQueueNextBatch = observer(function MergeQueueNextBatch({
  projectPath,
  minutes,
}: {
  projectPath: string;
  minutes: number | undefined;
}) {
  const root = useStore(RootStore);
  const store = root.mergeQueueStore;
  const queue = store.queue(projectPath);
  const waiting = store.waiting(projectPath);
  const selection = store.selection(projectPath);
  // Only Project Chat releases what it holds.
  const held = selection.filter(
    ({ sessionId, held }) => held && root.sessionMetadataStore.landingHold(sessionId) === undefined,
  );
  const ready = selection.filter((session) => !session.held);
  const running = queue.activity !== undefined;
  const shared = queue.projectPaths.length > 1;
  const all = useRef<HTMLInputElement>(null);
  const some = selection.length > 0 && selection.length < waiting.length;
  useEffect(() => {
    if (all.current) all.current.indeterminate = some;
  }, [some]);
  const idsOf = (sessions: typeof selection) => sessions.map(({ sessionId }) => sessionId);
  const holding = store.isPending("hold");
  // Without a selection, "Start again" beside the problem does the same.
  const restarts = !running && selection.length === 0 && mergeQueueProblem(queue) !== undefined;
  const startable =
    waiting.some((session) => !session.held) &&
    (selection.length === 0 || ready.length > 0) &&
    !store.isPending("start");
  return (
    <MergeQueueSection
      title="Next batch"
      detail={
        running && waiting.length > 0
          ? "After this check"
          : minutes !== undefined && mergeQueueProblem(queue)
            ? `Starts in ${minutes} min`
            : undefined
      }
      actions={
        waiting.length > 1 && (
          <label className="flex min-h-7 cursor-pointer items-center gap-2 text-xs text-muted-foreground phone:min-h-11">
            Select all
            <Input
              ref={all}
              type="checkbox"
              checked={selection.length === waiting.length}
              onChange={(event) => store.select(idsOf(waiting), event.target.checked)}
            />
          </label>
        )
      }
    >
      {waiting.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {running ? "Nothing is waiting." : "Sessions join when they finish."}
        </p>
      ) : (
        <>
          <ul>
            {waiting.map(({ sessionId, held, chosen }) => {
              const title = root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session";
              const request = store.request(sessionId);
              const hold = root.sessionMetadataStore.landingHold(sessionId);
              return (
                <MergeQueueSession
                  key={sessionId}
                  sessionId={sessionId}
                  leading={
                    <Input
                      type="checkbox"
                      className="mt-1.5"
                      aria-label={`Select ${title}`}
                      checked={store.isSelected(sessionId)}
                      onChange={(event) => store.select([sessionId], event.target.checked)}
                    />
                  }
                  facts={[
                    held && (hold === undefined ? "Held" : landingHoldLabel(hold)),
                    chosen && "In the next batch",
                    request?.queuedAt !== undefined && `Joined ${shortDateTime(request.queuedAt)}`,
                    shared &&
                      request?.projectPath &&
                      root.projectCatalogStore.nameForPath(request.projectPath),
                  ]}
                />
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!restarts && (
              <Button size="sm" disabled={!startable} onClick={() => void store.start(projectPath)}>
                {`Check and merge ${ready.length ? `${ready.length} selected` : "all"}${running ? " next" : ""}`}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={!ready.length || holding}
              onClick={() => void store.hold(projectPath, idsOf(ready), true)}
            >
              Hold
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!held.length || holding}
              onClick={() => void store.hold(projectPath, idsOf(held), false)}
            >
              Release
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!selection.length}
              onClick={() => store.askForNote(idsOf(selection))}
            >
              Send back…
            </Button>
          </div>
        </>
      )}
    </MergeQueueSection>
  );
});
