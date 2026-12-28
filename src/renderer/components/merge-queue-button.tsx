import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { MergeQueue } from "../../contracts/worktrees/auto-merge";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const activities = {
  combining: "Combining",
  checking: "Checking",
  searching: "Finding what fails in",
  merging: "Merging",
} satisfies Record<NonNullable<MergeQueue["activity"]>, string>;

/** The state of a queue in a few words. The line in the list has no room for `startWords`. */
function queueLabel(queue: MergeQueue, now: number, startWords = "starts in ") {
  const batch = queue.sessions.filter((session) => session.inBatch).length;
  const waiting = queue.sessions.length - batch;
  const start =
    queue.startsAt === undefined
      ? queue.managers
        ? queue.managers.some((manager) => manager.problem)
          ? " · manager closed"
          : " · managed"
        : ""
      : ` · ${startWords}${Math.max(0, Math.ceil((queue.startsAt - now) / 60_000))} min`;
  const parts = [];
  if (queue.problem) parts.push(queue.problem.summary);
  else if (queue.activity) parts.push(`${activities[queue.activity]} ${batch}`);
  if (waiting) parts.push(`${waiting} waiting${start}`);
  return parts.join(" · ");
}

/** Finished work of this project that waits to be checked together, or is being checked. */
export const MergeQueueButton = observer(function MergeQueueButton({
  projectPath,
}: {
  projectPath: string;
}) {
  const queue = useStore(RootStore).autoMergeStore.queueFor(projectPath);
  return queue ? <MergeQueuePopover queue={queue} projectPath={projectPath} /> : null;
});

const MergeQueuePopover = observer(function MergeQueuePopover({
  queue,
  projectPath,
}: {
  queue: MergeQueue;
  projectPath: string;
}) {
  const { autoMergeStore, sessionMetadataStore } = useStore(RootStore);
  // The minutes are worked out on every render; this keeps them moving while nothing else changes.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = Date.now();
  const label = queueLabel(queue, now);
  const groups = [
    { title: "In this batch", sessions: queue.sessions.filter((session) => session.inBatch) },
    { title: "Waiting", sessions: queue.sessions.filter((session) => !session.inBatch) },
  ].filter((group) => group.sessions.length);
  return (
    <Popover>
      <PopoverTrigger
        size="sm"
        variant="ghost"
        className="h-7 w-full min-w-0 gap-3 pr-2.5 pl-6.5 text-xs font-medium text-muted-foreground"
        aria-label={`Merge queue: ${label}`}
      >
        <span className="shrink-0">Merge queue</span>
        <span className="ml-auto truncate font-normal tabular-nums">
          {queueLabel(queue, now, "")}
        </span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[min(22rem,calc(100vw-24px))] flex-col overflow-hidden p-0"
        aria-label="Merge queue"
      >
        <div className="border-b border-border/65 bg-sidebar/30 px-3 py-2">
          <h2 className="text-xs font-semibold text-foreground">Merge queue</h2>
          <p className="text-xs tabular-nums text-muted-foreground">{label}</p>
        </div>
        <div className="grid min-h-0 max-h-96 gap-3 overflow-y-auto px-3 py-2.5 text-xs">
          {queue.problem && (
            <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {queue.problem.detail}
            </p>
          )}
          {queue.managers?.map(({ projectPath: path, sessionId, problem }) => (
            <p key={path} className="text-muted-foreground">
              {problem
                ? `The merge manager cannot decide any more: ${problem}. Nothing merges by itself. Choose another one in Project settings, or start the batch yourself.`
                : `${sessionMetadataStore.sessionTitle(sessionId) ?? "The merge manager"} decides what merges and when.`}
            </p>
          ))}
          {groups.map(({ title, sessions }) => (
            <section key={title} aria-label={title}>
              <h3 className="font-medium text-muted-foreground">{title}</h3>
              <ul className="mt-1 grid gap-1">
                {sessions.map(({ sessionId }) => (
                  <li key={sessionId} className="truncate text-foreground">
                    {sessionMetadataStore.sessionTitle(sessionId) ?? "Session"}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div className="flex justify-end border-t border-border/65 px-3 py-2">
          <Button
            size="sm"
            variant="outline"
            disabled={
              autoMergeStore.starting(projectPath) ||
              queue.sessions.every((session) => session.inBatch)
            }
            onClick={() => void autoMergeStore.startBatch(projectPath)}
          >
            Start now
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
});
