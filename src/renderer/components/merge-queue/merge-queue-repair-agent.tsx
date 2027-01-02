import { observer, useStore } from "r-state-tree/react";
import type { MergeQueueWorker } from "../../../contracts/worktrees/merge-queue-work";
import { agentRunLabels } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { SessionActivityIndicator, sessionActivityLabel } from "../session-activity-indicator";
import { Button } from "../ui/button";
import { MetaList } from "../ui/meta-list";
import { Elapsed } from "./merge-queue-elapsed";

/** The session that repairs the running batch: what goes on there or for it, and since when. */
export const MergeQueueRepairAgent = observer(function MergeQueueRepairAgent({
  sessionId,
  worker,
  startedAt,
  task,
}: {
  sessionId: string;
  /** Absent until the backend lists it. */
  worker: MergeQueueWorker | undefined;
  startedAt: number | undefined;
  task: string | undefined;
}) {
  const root = useStore(RootStore);
  const { run, idleSince } = worker ?? {};
  const name = root.sessionMetadataStore.sessionTitle(sessionId) ?? "Agent of this batch";
  const activity =
    run || idleSince !== undefined
      ? undefined
      : root.sessionMetadataStore.sessionActivity(sessionId);
  const status = run
    ? agentRunLabels(run).doing
    : idleSince !== undefined
      ? "Nothing is running"
      : activity === "running"
        ? "The agent is working"
        : ((activity && activity !== "unread" && sessionActivityLabel(activity)) ??
          "Handing the batch to the agent");
  const since = run?.startedAt ?? idleSince ?? startedAt;
  return (
    <ul aria-label="Active repair">
      <li className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2 text-sm">
        <div className="grid min-w-0 flex-1 basis-60 gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3">
            <span role="status" className="font-medium wrap-anywhere">
              {status}
            </span>
            <span className="flex items-center gap-1.5 text-foreground/80">
              <MetaList items={[since !== undefined && <Elapsed start={since} />, task]} />
              {/* The heading's dot already says that it works. */}
              {activity !== "running" && <SessionActivityIndicator activity={activity} />}
            </span>
          </div>
          {run && (
            <code
              className="line-clamp-2 font-mono text-xs wrap-anywhere"
              data-tooltip={run.command}
            >
              {run.command}
            </code>
          )}
          <p className="leading-relaxed text-foreground/80">
            {idleSince !== undefined && !run
              ? "The agent has not decided how the batch goes on, and nothing is due to wake it. Open its session to see where it stopped, or stop the batch."
              : run
                ? "You can leave this to the agent. Cake wakes it with the result."
                : "You can leave this to the agent. The check runs again after the repair."}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Open repair session: ${name}`}
          onClick={() =>
            void root.conversationNavigatorStore.open({
              target: { kind: "project-session", sessionId },
            })
          }
        >
          Open repair session
        </Button>
      </li>
    </ul>
  );
});
