import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { groupRuns, type MergeBatchRecord } from "../../../contracts/worktrees/merge-queue-history";
import { mergeBatchOutcome } from "../../lib/merge-queue-status";
import { RootStore } from "../../stores/RootStore";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { MetaList } from "../ui/meta-list";
import { ShortTime } from "../ui/short-time";
import { MergeBatchRepair } from "./merge-batch-repair";
import { MergeCheck } from "./merge-check";
import { MergeQueueSession } from "./merge-queue-session";

const starters = {
  timer: "Started automatically",
  user: "Started by you",
  "project-chat": "Started by Project Chat",
  manager: "Started by the merge manager",
} satisfies Record<MergeBatchRecord["startedBy"], string>;
const outcomes = { merged: "Merged", returned: "Sent back", left: "Not merged" };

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
            <p className="text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {batch.problem.detail}
            </p>
          )}
          <MergeBatchRepair batch={batch} />
          <ul aria-label="Sessions in this batch">
            {batch.sessions.map(({ sessionId, title, outcome, reason, landedCommit }) => (
              <MergeQueueSession
                key={sessionId}
                sessionId={sessionId}
                title={title}
                facts={[
                  outcomes[outcome ?? "left"],
                  landedCommit && <code className="font-mono">{landedCommit.slice(0, 9)}</code>,
                ]}
                note={reason}
              />
            ))}
          </ul>
          {groupRuns(batch.checks).map((runs) => (
            <MergeCheck key={runs[0].id} runs={runs} batch={batch} />
          ))}
        </div>
      )}
    </li>
  );
});

/** Finished batches of this repository, newest first. */
export const MergeQueueHistory = observer(function MergeQueueHistory({
  projectPath,
}: {
  projectPath: string;
}) {
  const batches = useStore(RootStore).mergeQueueStore.history(projectPath);
  return (
    <section aria-label="History" className="grid min-w-0 gap-2">
      <h1 className="font-display text-xl font-semibold tracking-tight">Past batches</h1>
      {!batches.length && <p className="text-sm text-foreground/80">No finished batches yet.</p>}
      <ul>
        {batches.map((batch) => (
          <FinishedBatch key={batch.id} batch={batch} />
        ))}
      </ul>
    </section>
  );
});
