import type { MergeBatchRecord } from "../../../contracts/worktrees/merge-queue-history";
import { MergeCheckFailure } from "./merge-check-failure";
import { MergeQueueSession } from "./merge-queue-session";

/** What happened to a batch after its check failed: who took it over, and what changed. */
export function MergeBatchRepair({ batch, task }: { batch: MergeBatchRecord; task?: string }) {
  const { agent, repair, unreliable } = batch;
  return (
    <>
      {agent && (
        <ul aria-label="Agent of this batch">
          <MergeQueueSession
            sessionId={agent.sessionId}
            title="Agent of this batch"
            facts={[task ?? "Decided how this batch goes on"]}
            live={task !== undefined}
          />
        </ul>
      )}
      {repair && (
        <p className="text-xs leading-relaxed wrap-anywhere">
          <span className="font-medium">Repaired in </span>
          <code className="font-mono">{repair.commit.slice(0, 9)}</code>: {repair.reason}
        </p>
      )}
      {unreliable && (
        <section aria-label="Unreliable" className="grid gap-1 text-xs">
          <h3 className="font-medium">Unreliable: failed, then passed on the same commit</h3>
          <MergeCheckFailure tests={{ names: unreliable }} command={undefined} />
        </section>
      )}
    </>
  );
}
