import type { MergeBatchRecord } from "../../../contracts/worktrees/merge-queue-history";
import { MergeCheckFailure } from "./merge-check-failure";
import { MergeQueueSession } from "./merge-queue-session";

function Repaired({ commit, reason }: { commit: string; reason: string }) {
  return (
    <>
      <span className="font-medium">Repaired in </span>
      <code className="font-mono">{commit.slice(0, 9)}</code>: {reason}
    </>
  );
}

/** What happened to a batch after its check failed: who took it over, and what changed. */
export function MergeBatchRepair({
  batch,
  repairing = false,
}: {
  batch: MergeBatchRecord;
  repairing?: boolean;
}) {
  const { carriedRepairs = [], earlierAgents = [], repair, unreliable } = batch;
  const agent = repairing ? undefined : batch.agent;
  const tookOver = (failure: string | undefined) =>
    failure ? `Took over: ${failure}` : "Decided how this batch goes on";
  return (
    <>
      {carriedRepairs.length > 0 && (
        <ul aria-label="Repairs of earlier batches" className="grid gap-1 text-xs leading-relaxed">
          {carriedRepairs.map(({ batchId, commit, reason, applied, problem }) => (
            <li key={batchId} className="wrap-anywhere">
              {problem === undefined ? (
                <>
                  From an earlier batch.{" "}
                  <Repaired commit={applied?.commit ?? commit} reason={reason} />
                </>
              ) : (
                <>
                  <span className="font-medium">Repair of an earlier batch left out: </span>
                  {reason} {problem}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {(agent || earlierAgents.length > 0) && (
        <ul aria-label="Agents of this batch">
          {earlierAgents.map(({ sessionId, failure, repair }) => (
            <MergeQueueSession
              key={sessionId}
              sessionId={sessionId}
              title="Earlier agent of this batch"
              facts={[tookOver(failure)]}
              note={repair && <Repaired {...repair} />}
            />
          ))}
          {agent && (
            <MergeQueueSession
              sessionId={agent.sessionId}
              title="Agent of this batch"
              facts={[tookOver(agent.failure)]}
              note={repair && <Repaired {...repair} />}
            />
          )}
        </ul>
      )}
      {repair && !agent && (
        <p className="text-xs leading-relaxed wrap-anywhere">
          <Repaired {...repair} />
        </p>
      )}
      {unreliable && (
        <section aria-label="Unreliable" className="grid gap-1 text-xs">
          <h3 className="font-medium">Unreliable: failed, then passed on the same commit</h3>
          <MergeCheckFailure tests={{ names: unreliable }} />
        </section>
      )}
    </>
  );
}
