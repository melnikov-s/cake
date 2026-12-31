import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import {
  groupRuns,
  mergedUnchecked,
  type MergeBatchRecord,
} from "../../../contracts/worktrees/merge-queue-history";
import { problemText } from "../../../contracts/worktrees/merge-stop-text";
import { joinedLabel, mergeBatchOutcome } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { MetaList } from "../ui/meta-list";
import { ShortTime } from "../ui/short-time";
import { MergeBatchRepair } from "./merge-batch-repair";
import { MergeCheck } from "./merge-check";
import { MergeCheckSkipped } from "./merge-check-skipped";
import { MergeQueueSession } from "./merge-queue-session";

const starters = {
  timer: "Started automatically",
  user: "Started by you",
  "project-chat": "Started by Project Chat",
  manager: "Started by the merge manager",
} satisfies Record<MergeBatchRecord["startedBy"], string>;
const askedIn = {
  user: "",
  "project-chat": ", in Project Chat",
  manager: ", in the merge manager’s session",
} satisfies Record<NonNullable<MergeBatchRecord["mergedNow"]>["by"], string>;
const outcomes = { merged: "Merged", returned: "Sent back", left: "Not merged" };

const SessionsOf = ({ batch }: { batch: MergeBatchRecord }) => (
  <ul aria-label="Sessions in this batch">
    {batch.sessions.map((session) => (
      <MergeQueueSession
        key={session.sessionId}
        sessionId={session.sessionId}
        title={session.title}
        facts={[
          outcomes[session.outcome ?? "left"],
          joinedLabel(session),
          session.landedCommit && (
            <code className="font-mono">{session.landedCommit.slice(0, 9)}</code>
          ),
        ]}
        note={session.reason}
      />
    ))}
  </ul>
);

const FinishedBatch = observer(function FinishedBatch({ batch }: { batch: MergeBatchRecord }) {
  const [open, setOpen] = useState(false);
  const { title, status } = mergeBatchOutcome(batch);
  return (
    <li className="border-b border-hairline-subtle last:border-b-0">
      <DisclosureTrigger
        className="min-h-10 text-sm"
        wrapTitle
        open={open}
        status={status}
        title={title}
        trailing={<ShortTime at={batch.endedAt ?? batch.startedAt} />}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <div className="grid gap-4 pb-4">
          <MetaList
            className="text-xs text-muted-foreground"
            items={[starters[batch.startedBy], `Into ${batch.targetBranch}`]}
          />
          {batch.problem && (
            <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {batch.checks.some((run) => run.id === batch.problem?.checkId)
                ? batch.problem.detail
                : problemText(batch.problem)}
            </p>
          )}
          <SessionsOf batch={batch} />
          {batch.mergedNow && (
            <section aria-label="Merged now" className="grid gap-1 text-xs">
              <h3 className="font-medium">
                {`You chose to merge ${mergedUnchecked(batch) ? "without the complete check" : "work on hold"}${askedIn[batch.mergedNow.by]}`}
              </h3>
              {batch.combined?.steps.length === 0 && <p>The project had no check command.</p>}
              <MergeCheckSkipped steps={batch.mergedNow.skipped} />
              {batch.mergedNow.holds?.map(({ sessionId, reason }) => (
                <p key={sessionId} className="wrap-anywhere">
                  Hold overridden for{" "}
                  {batch.sessions.find((session) => session.sessionId === sessionId)?.title}:{" "}
                  {reason}
                </p>
              ))}
            </section>
          )}
          <MergeBatchRepair batch={batch} />
          {groupRuns(batch.checks).map((runs) => (
            <MergeCheck key={runs[0].id} runs={runs} batch={batch} />
          ))}
        </div>
      )}
    </li>
  );
});

/** Finished batches of this repository, and what merged beside them on the fast track. */
export const MergeQueueHistory = observer(function MergeQueueHistory({
  projectPath,
}: {
  projectPath: string;
}) {
  const merges = useStore(RootStore).mergeQueueStore.merges(projectPath);
  return (
    <section aria-label="History" className="grid min-w-0 gap-2">
      <h1 className="font-display text-xl font-semibold tracking-tight">Merge history</h1>
      {!merges.length && <p className="text-sm text-foreground/80">Nothing has merged yet.</p>}
      <ul>
        {merges.map((item) =>
          item.kind === "batch" ? (
            <FinishedBatch key={item.batch.id} batch={item.batch} />
          ) : (
            <MergeQueueSession
              key={item.merge.operationId}
              sessionId={item.merge.sessionId}
              title={item.merge.title}
              fastTrack
              facts={[
                "Merged on the fast track",
                item.merge.commit && (
                  <code className="font-mono">{item.merge.commit.slice(0, 9)}</code>
                ),
              ]}
              actions={<ShortTime at={item.at} className="text-xs text-muted-foreground" />}
            />
          ),
        )}
      </ul>
    </section>
  );
});
