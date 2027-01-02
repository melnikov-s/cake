import { useEffect, useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import { workingSessionsLabel } from "../../../utils/next-merge-batch";
import { mergeQueueProblem, useTimeLeft } from "../../lib/merge-queue-status";
import { landingHoldLabel } from "../../lib/session-wait";
import { shortDateTime } from "../../lib/short-date-time";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { MetaList } from "../ui/meta-list";
import { Input } from "../ui/input";
import { MergeQueueSection } from "./merge-queue-section";
import { MergeQueueSession } from "./merge-queue-session";

/** Finished work in the order it joined, and what the user can decide about it. */
export const MergeQueueNextBatch = observer(function MergeQueueNextBatch({
  projectPath,
}: {
  projectPath: string;
}) {
  const root = useStore(RootStore);
  const store = root.mergeQueueStore;
  const queue = store.queue(projectPath);
  const running = queue.activity !== undefined;
  const waiting = store.waiting(projectPath);
  const stoppedWith = store.stoppedWith(projectPath);
  // With nothing else in the queue, its heading already has the reason.
  const [heldFor, ...otherReasons] = store.holdReasons(projectPath);
  const allHeldFor =
    !running && !otherReasons.length && waiting.every((session) => session.held)
      ? heldFor
      : undefined;
  const selection = store.selection(projectPath);
  const held = selection.filter((session) => session.held);
  const ready = selection.filter((session) => !session.held);
  const left = useTimeLeft(queue.startsAt);
  const shared = queue.projectPaths.length > 1;
  const all = useRef<HTMLInputElement>(null);
  const some = selection.length > 0 && selection.length < waiting.length;
  useEffect(() => {
    if (all.current) all.current.indeterminate = some;
  }, [some]);
  const idsOf = (sessions: typeof selection) => sessions.map(({ sessionId }) => sessionId);
  const holding = store.isAsked(projectPath, "hold");
  // Without a selection, "Start again" beside the problem does the same.
  const restarts = !running && selection.length === 0 && mergeQueueProblem(queue) !== undefined;
  const startable =
    waiting.some((session) => !session.held) &&
    (selection.length === 0 || ready.length > 0) &&
    !store.isAsked(projectPath, "start");
  const addable = store.addable(projectPath);
  // Then the next batch takes what waits anyway, so adding is what the user decides here.
  const addsFirst = running && store.startsByItself(projectPath);
  const add = running && (
    <Button
      size="sm"
      variant={addsFirst ? "default" : "outline"}
      disabled={!addable.length || store.isAsked(projectPath, "add")}
      onClick={() => store.askToAdd(projectPath)}
    >
      {`Add ${ready.length ? ready.length : "all"} to current batch`}
    </Button>
  );
  if (!running && !waiting.length && !queue.closing?.length) return null;
  const timing = waiting.some((session) => session.chosen)
    ? "Selection starts after this batch"
    : !waiting.some((session) => !session.held)
      ? undefined
      : left !== undefined
        ? left
          ? queue.workingSessions
            ? `${workingSessionsLabel(queue.workingSessions)} for up to ${left}`
            : `Ready in ${left}`
          : "Starts after this batch"
        : store.startOf(projectPath) === "manual"
          ? "Waiting for you to start"
          : store.managerOf(projectPath) !== undefined
            ? "Merge manager decides"
            : undefined;
  return (
    <MergeQueueSection
      title="Next batch"
      detail={running && <MetaList items={[...store.state(projectPath, left).facts, timing]} />}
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
        <p className="text-sm text-foreground/80">
          {running
            ? "Nothing is waiting."
            : root.autoMergeStore.forProject(projectPath)?.enabled
              ? "Delegated sessions join when they finish."
              : "Auto-merge is off. Add a session from its own merge actions."}
        </p>
      ) : (
        <>
          <ul>
            {waiting.map(({ sessionId, held, chosen, adding, notAdded }) => {
              const title = root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session";
              const request = store.request(sessionId);
              const hold = store.holdReason(projectPath, sessionId);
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
                    held &&
                      (hold === undefined || hold === allHeldFor ? "Held" : landingHoldLabel(hold)),
                    stoppedWith.has(sessionId) &&
                      `In the ${queue.paused && !queue.problem ? "paused" : "stopped"} batch`,
                    chosen && "In the next batch",
                    adding && "Joins the current batch",
                    request?.queuedAt !== undefined && `Joined ${shortDateTime(request.queuedAt)}`,
                    shared &&
                      request?.projectPath &&
                      root.projectCatalogStore.nameForPath(request.projectPath),
                  ]}
                  note={notAdded !== undefined && `Not in the current batch: ${notAdded}`}
                />
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {addsFirst && add}
            {!restarts && (!addsFirst || selection.length > 0) && (
              <Button
                size="sm"
                variant={addsFirst ? "outline" : "default"}
                disabled={!startable}
                onClick={() => void store.start(projectPath)}
              >
                {`Check and merge ${ready.length ? `${ready.length} selected` : "all"}${running ? " next" : ""}`}
              </Button>
            )}
            {!addsFirst && add}
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                store.askToMergeNow({ sessionIds: idsOf(selection.length ? selection : waiting) })
              }
            >
              Merge now…
            </Button>
            {ready.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={holding}
                onClick={() => void store.hold(projectPath, idsOf(ready), true)}
              >
                Hold
              </Button>
            )}
            {held.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={holding}
                onClick={() => void store.hold(projectPath, idsOf(held), false)}
              >
                Release
              </Button>
            )}
            {selection.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => store.askForNote(idsOf(selection))}
              >
                Request changes…
              </Button>
            )}
          </div>
        </>
      )}
    </MergeQueueSection>
  );
});
