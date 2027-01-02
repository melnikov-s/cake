import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { groupRuns, type MergeBatchRecord } from "../../../contracts/worktrees/merge-queue-history";
import { mergedText, mergeStopText } from "../../../contracts/worktrees/merge-stop-text";
import { joinedLabel, mergeQueueProblem, useTimeLeft } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { MenuButton } from "../ui/context-menu";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { MoreIcon } from "../ui/icons";
import { MetaList } from "../ui/meta-list";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { StatusDot } from "../ui/status-dot";
import { MergeBatchRepair } from "./merge-batch-repair";
import { MergeCheck } from "./merge-check";
import { MergeCheckSteps } from "./merge-check-steps";
import { Elapsed } from "./merge-queue-elapsed";
import { MergeQueueProblems } from "./merge-queue-problem";
import { MergeQueueRepairAgent } from "./merge-queue-repair-agent";
import { MergeQueueSession } from "./merge-queue-session";

function StopBatch({ disabled, stop }: { disabled: boolean; stop: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger size="sm" variant="outline" disabled={disabled}>
        Stop batch…
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Stop this batch?"
        className="grid w-80 gap-3 p-4 text-sm"
      >
        <h2 className="font-semibold">Stop this batch?</h2>
        <p>
          Cake stops the current batch and cancels any request to start the next one. A merge
          already in progress finishes first. Unmerged sessions keep their places in the queue.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              setOpen(false);
              stop();
            }}
          >
            Stop batch
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function EarlierAttempts({
  batch,
  checks,
  repairing,
}: {
  batch: MergeBatchRecord;
  checks: ReturnType<typeof groupRuns>;
  repairing: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (
    !checks.length &&
    !batch.earlierAgents?.length &&
    !batch.repair &&
    !batch.carriedRepairs?.length &&
    !batch.unreliable &&
    (!batch.agent || repairing)
  )
    return null;
  return (
    <div className="grid min-w-0 gap-2">
      <DisclosureTrigger
        className="min-h-7 text-sm text-foreground/80 hover:text-foreground"
        chevronPosition="start"
        title="Earlier checks and repairs"
        open={open}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <div className="grid min-w-0 gap-4">
          <MergeBatchRepair batch={batch} repairing={repairing} />
          {checks.toReversed().map((runs) => (
            <MergeCheck key={runs[0].id} runs={runs} batch={batch} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The status and controls stay together, even before the batch record arrives. */
export const MergeQueueRunningBatch = observer(function MergeQueueRunningBatch({
  projectPath,
}: {
  projectPath: string;
}) {
  const root = useStore(RootStore);
  const store = root.mergeQueueStore;
  const queue = store.queue(projectPath);
  const batch = store.runningBatch(projectPath);
  const left = useTimeLeft(queue.startsAt);
  const { title, facts, countsDown } = store.state(projectPath, left);
  const problem = mergeQueueProblem(queue);
  const standstill = queue.activity ? undefined : store.standstill(projectPath);
  // What went wrong says more than that the queue stands still.
  const heading = standstill && problem ? problem.summary : title;
  const explains = standstill?.headline === heading;
  const restart = store.restart(projectPath);
  const members = queue.sessions.filter((session) => session.inBatch);
  // The place for what the record brings is there from the start.
  const starting = queue.starting !== undefined;
  const startedAt = queue.starting ?? batch?.startedAt;
  const repairing = queue.activity === "repairing";
  const agentId = queue.agentSessionId ?? batch?.agent?.sessionId;
  const agent = store.batchAgent(projectPath);
  const idle = repairing && agent?.idleSince !== undefined;
  const groups = groupRuns(batch?.checks ?? []);
  // A retry has its own run ID. An older round can resume after it passes.
  const current = groups.filter((runs) => {
    const last = runs.at(-1)!;
    return (
      runs.some((run) => run.endedAt === undefined) ||
      ((queue.activity === "checking" || queue.activity === "asleep") &&
        last === batch?.checks.at(-1) &&
        last.next &&
        last.result === "passed")
    );
  });
  const previous = groups.filter((runs) => !current.includes(runs));
  const failure =
    repairing &&
    (store.check(projectPath, agent?.checkId) ??
      batch?.checks.findLast((run) => run.result === "exit"));
  return (
    <div
      role="region"
      aria-label={queue.activity ? "Current batch" : "Queue status"}
      className="grid min-w-0 gap-3"
    >
      <header className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-48 gap-1">
          <h1 className="flex items-center gap-2.5 font-display text-xl font-semibold tracking-tight tabular-nums">
            {queue.activity ? (
              <StatusDot
                size="lg"
                status={
                  problem || idle
                    ? "attention"
                    : queue.activity === "asleep"
                      ? "pending"
                      : "running"
                }
              />
            ) : (
              explains && (
                <StatusDot
                  size="lg"
                  status={standstill.wanted ? "stopped" : queue.problem ? "failed" : "attention"}
                />
              )
            )}
            {/* A countdown must not talk over the rest of the view. */}
            <span role="status" aria-live={countsDown ? "off" : undefined}>
              {heading}
            </span>
          </h1>
          {startedAt !== undefined && !current.length && !repairing && (
            <span className="text-sm text-foreground/80">
              <Elapsed start={startedAt} />
            </span>
          )}
          {!queue.activity && (explains || facts.length > 0) && (
            <MetaList
              className="text-sm wrap-anywhere text-foreground/80 tabular-nums"
              items={[
                heading !== title && title,
                explains && standstill.problem.merged && mergedText(standstill.problem.merged),
                ...facts,
              ]}
            />
          )}
          {!queue.activity && !queue.sessions.length && !queue.closing?.length && (
            <p className="text-sm text-foreground/80">Sessions join when they finish.</p>
          )}
        </div>
        {standstill && problem && (
          <Button
            size="sm"
            variant={
              mergeStopText(problem, {
                waiting: [],
                restart,
                repairing: standstill.repairs.length,
              }).needsUser
                ? "default"
                : "outline"
            }
            disabled={
              !store.waiting(projectPath).some((session) => !session.held) ||
              store.isAsked(projectPath, "start")
            }
            onClick={() => void store.start(projectPath, true)}
          >
            Start again
          </Button>
        )}
        {queue.activity && (
          <div className="flex flex-wrap items-center gap-2">
            {(batch || starting) && (
              <Button
                size="sm"
                variant="outline"
                // It asks again if something keeps the merge waiting.
                disabled={starting || queue.stopping || (queue.mergingNow && !queue.problem)}
                onClick={() => batch && store.askToMergeNow({ batchId: batch.id })}
              >
                Merge now…
              </Button>
            )}
            <StopBatch
              key={batch?.id}
              disabled={starting || !!queue.stopping}
              stop={() => void store.stop(projectPath)}
            />
          </div>
        )}
      </header>
      <MergeQueueProblems projectPath={projectPath} heading={heading} />
      {batch &&
        current.map((runs) => <MergeCheck key={runs[0].id} runs={runs} batch={batch} current />)}
      {repairing && agentId && (
        <MergeQueueRepairAgent
          sessionId={agentId}
          worker={agent}
          startedAt={agent?.since ?? batch?.agent?.startedAt}
          // The failed steps below say it already.
          task={failure ? undefined : (agent?.task ?? batch?.agent?.failure)}
        />
      )}
      {repairing && !agentId && !queue.mergingNow && (
        <p className="text-sm leading-relaxed">
          Cake is starting a session for the repair. The check runs again after it.
        </p>
      )}
      {failure && (
        <MergeCheckSteps
          label="Failed steps"
          steps={store.lastSteps(projectPath, [failure.id])}
          now={0}
        />
      )}
      {members.length > 0 && (
        <div className="min-w-0 pt-2">
          <h2 className="mb-1 text-base font-semibold tracking-tight">Included sessions</h2>
          <ul aria-label="Sessions in this batch">
            {members.map(({ sessionId }) => {
              const name = root.sessionMetadataStore.sessionTitle(sessionId) ?? "Session";
              const joined = batch?.sessions.find((item) => item.sessionId === sessionId);
              return (
                <MergeQueueSession
                  key={sessionId}
                  sessionId={sessionId}
                  facts={[joined && joinedLabel(joined)]}
                  actions={
                    // A merge that Cake has to finish first cannot lose a session any more.
                    !queue.stopping &&
                    !problem && (
                      <MenuButton
                        menuLabel={name}
                        tooltip="Session actions"
                        ariaLabel={`Actions for ${name}`}
                        items={[
                          {
                            label: "Open session",
                            onSelect: () =>
                              void root.conversationNavigatorStore.open({
                                target: { kind: "project-session", sessionId },
                              }),
                          },
                          ...(queue.mergingNow
                            ? []
                            : [
                                {
                                  label: "Merge only this now…",
                                  onSelect: () => store.askToMergeNow({ sessionIds: [sessionId] }),
                                },
                              ]),
                          {
                            label: "Request changes…",
                            onSelect: () => store.askForNote([sessionId]),
                          },
                        ]}
                      >
                        <MoreIcon />
                      </MenuButton>
                    )
                  }
                />
              );
            })}
          </ul>
        </div>
      )}
      {batch && (
        <EarlierAttempts key={batch.id} batch={batch} checks={previous} repairing={repairing} />
      )}
    </div>
  );
});
