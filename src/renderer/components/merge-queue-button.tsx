import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { MergeQueue } from "../../contracts/worktrees/auto-merge";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const activities = {
  combining: "Combining",
  checking: "Checking",
  searching: "Finding what fails in",
  merging: "Merging",
} satisfies Record<NonNullable<MergeQueue["activity"]>, string>;

const emptyQueue: MergeQueue = { projectPaths: [], sessions: [] };

/** The state of a queue in a few words. The line in the list has no room for `startWords`. */
function queueLabel(queue: MergeQueue, now: number, paused: boolean, startWords = "starts in ") {
  const batch = queue.sessions.filter((session) => session.inBatch).length;
  const waiting = queue.sessions.length - batch;
  const start = paused
    ? ""
    : queue.startsAt === undefined
      ? queue.managers
        ? queue.managers.some((manager) => manager.problem)
          ? " · manager closed"
          : " · managed"
        : ""
      : ` · ${startWords}${Math.max(0, Math.ceil((queue.startsAt - now) / 60_000))} min`;
  const parts = [];
  if (paused) parts.push("Paused");
  if (queue.problem) parts.push(queue.problem.summary);
  else if (queue.activity) parts.push(`${activities[queue.activity]} ${batch}`);
  if (waiting) parts.push(`${waiting} waiting${start}`);
  return parts.join(" · ");
}

/**
 * Finished work of this project that waits to be checked together, or is being checked. It stays
 * while nothing waits, so that the user can always resume the queue or change its time.
 */
export const MergeQueueButton = observer(function MergeQueueButton({
  projectPath,
}: {
  projectPath: string;
}) {
  const { autoMergeStore } = useStore(RootStore);
  const queue = autoMergeStore.queueFor(projectPath);
  return queue || autoMergeStore.hasQueue(projectPath) ? (
    <MergeQueuePopover queue={queue ?? emptyQueue} projectPath={projectPath} />
  ) : null;
});

const MergeQueuePopover = observer(function MergeQueuePopover({
  queue,
  projectPath,
}: {
  queue: MergeQueue;
  projectPath: string;
}) {
  const { autoMergeStore, conversationNavigatorStore, projectCatalogStore, sessionMetadataStore } =
    useStore(RootStore);
  const [open, setOpen] = useState(false);
  // The minutes are worked out on every render; this keeps them moving while nothing else changes.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = Date.now();
  const paused = autoMergeStore.paused(projectPath);
  const switching = autoMergeStore.pendingTarget(projectPath) !== undefined;
  const managed = autoMergeStore.managerOf(projectPath) !== undefined;
  const nameOf = (path: string) => projectCatalogStore.nameForPath(path);
  // Projects on one repository share a queue, and each has its own pause and time.
  const others = queue.projectPaths.filter((path) => path !== projectPath);
  const differing = others.filter((path) => autoMergeStore.paused(path) !== paused);
  const otherTimes = others.filter(
    (path) =>
      !autoMergeStore.paused(path) &&
      !autoMergeStore.managerOf(path) &&
      autoMergeStore.batchMinutes(path) !== autoMergeStore.batchMinutes(projectPath),
  );
  const own = queue.sessions.filter(
    ({ sessionId, inBatch }) =>
      inBatch || !differing.includes(sessionMetadataStore.projectPath(sessionId) ?? projectPath),
  );
  const shown = { ...queue, sessions: own };
  const label = queueLabel(shown, now, paused);
  const scope = others.length ? ` ${nameOf(projectPath)}` : "";
  const groups = [
    { title: "In this batch", sessions: own.filter((session) => session.inBatch) },
    { title: "Waiting", sessions: own.filter((session) => !session.inBatch) },
    {
      title: `${paused ? "Not paused" : "Paused"}: ${differing.map(nameOf).join(", ")}`,
      sessions: queue.sessions.filter((session) => !own.includes(session)),
    },
  ].filter((group) => group.sessions.length);
  const showTime = !managed;
  const timeValid = autoMergeStore.batchMinutesValid(projectPath);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) return;
    // A press outside removes the field before it loses focus.
    void autoMergeStore.saveBatchMinutes(projectPath);
    if (!timeValid) autoMergeStore.dropBatchMinutes(projectPath);
  };
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger
        size="sm"
        variant="ghost"
        className="h-7 w-full min-w-0 gap-3 pr-2.5 pl-6.5 text-xs font-medium text-muted-foreground"
        aria-label={`Merge queue: ${label || "empty"}`}
      >
        <span className="shrink-0">Merge queue</span>
        <span className="ml-auto truncate font-normal tabular-nums">
          {queueLabel(shown, now, paused, "")}
        </span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[min(22rem,calc(100vw-24px))] flex-col overflow-hidden p-0"
        aria-label="Merge queue"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border/65 bg-sidebar/30 px-3 py-2">
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-foreground">Merge queue</h2>
            <p className="text-xs tabular-nums text-muted-foreground">{label || "Empty"}</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="min-w-0 shrink-0"
            disabled={switching}
            aria-busy={switching}
            onClick={() => void autoMergeStore.toggle(projectPath)}
          >
            {`${paused ? "Resume" : "Pause"}${scope}`}
          </Button>
        </div>
        <div className="grid min-h-0 max-h-96 gap-3 overflow-y-auto px-3 py-2.5 text-xs empty:hidden">
          {paused && (
            <p className="text-muted-foreground">
              Finished work keeps joining. Nothing{scope && ` of${scope}`} merges until you resume.
            </p>
          )}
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
              <ul className="-mx-2 mt-0.5 grid">
                {sessions.map(({ sessionId }) => (
                  <li key={sessionId} className="min-w-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="w-full justify-start px-2 font-normal text-foreground"
                      onClick={() => {
                        changeOpen(false);
                        void conversationNavigatorStore.open({
                          target: { kind: "project-session", sessionId },
                        });
                      }}
                    >
                      <span className="truncate">
                        {sessionMetadataStore.sessionTitle(sessionId) ?? "Session"}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {showTime && otherTimes.length > 0 && (
            <p className="text-muted-foreground">
              {otherTimes
                .map(
                  (path) =>
                    `${nameOf(path)} collects for ${autoMergeStore.batchMinutes(path)} min.`,
                )
                .join(" ")}{" "}
              The first time that runs out starts the batch.
            </p>
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-border/65 px-3 py-2">
          {showTime && (
            <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <span className="truncate">{`Collect${scope} for`}</span>
              <Input
                size="sm"
                dictation={false}
                inputMode="numeric"
                className="w-14 shrink-0 tabular-nums"
                aria-label="Minutes to collect sessions"
                aria-invalid={!timeValid}
                title={timeValid ? undefined : "From 0 to 1440 minutes"}
                value={autoMergeStore.batchMinutesText(projectPath)}
                onChange={(event) =>
                  autoMergeStore.editBatchMinutes(projectPath, event.target.value)
                }
                onBlur={() => void autoMergeStore.saveBatchMinutes(projectPath)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void autoMergeStore.saveBatchMinutes(projectPath);
                  // Closes without saving, before the field loses focus.
                  if (event.key === "Escape") autoMergeStore.dropBatchMinutes(projectPath);
                }}
              />
              min
            </label>
          )}
          <Button
            size="sm"
            variant="outline"
            className="ml-auto shrink-0"
            disabled={
              paused ||
              autoMergeStore.starting(projectPath) ||
              own.every((session) => session.inBatch)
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
