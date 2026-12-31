import { useState, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import { useTranscriptScrollbar } from "../../hooks/use-transcript-scrollbar";
import { cn } from "../../lib/utils";
import { RootStore } from "../../stores/RootStore";
import { ChatHeader, chatHeaderSpaceClassName, chatHeaderSurfaceClassName } from "../chat-header";
import { SegmentedControlButton, SegmentedControlGroup } from "../ui/segmented-control";
import { MergeQueueAddDialog } from "./merge-queue-add-dialog";
import { MergeQueueHistory } from "./merge-queue-history";
import { MergeNowDialog } from "./merge-now-dialog";
import { MergeQueueNextBatch } from "./merge-queue-next-batch";
import { MergeQueueReturnDialog } from "./merge-queue-return-dialog";
import { MergeQueueRunningBatch } from "./merge-queue-running-batch";
import { MergeQueueSection } from "./merge-queue-section";
import { MergeQueueSession } from "./merge-queue-session";
import { MergeBatchStartControl } from "./merge-batch-start-control";

/** A project's merge queue, in the main pane in place of its Project Chat. */
export const MergeQueueView = observer(function MergeQueueView({
  projectPath,
  header,
}: {
  projectPath: string;
  /** The path to this view, where no pane header has it. */
  header?: ReactNode;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const [history, setHistory] = useState(false);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  useTranscriptScrollbar(scroller);
  // The running batch shows its own agent, and a problem who repairs it.
  const { agentSessionId, closing = [] } = store.queue(projectPath);
  const repairs = store.standstill(projectPath)?.repairs ?? [];
  const workers = store
    .workers(projectPath)
    .filter((worker) => worker.sessionId !== agentSessionId && !repairs.includes(worker));
  const abandoned = store.abandoned(projectPath);
  const unfinished = store.unfinished(projectPath);
  return (
    // In a narrow pane the header keeps the insets of the content.
    <div className="relative h-full min-h-0 @max-[40rem]/session-pane:[&>[data-slot=chat-header]>div]:[--chat-gutter:1rem] phone:[&>[data-slot=chat-header]>div]:[--chat-gutter:0.75rem]">
      {header && <ChatHeader>{header}</ChatHeader>}
      <div
        ref={setScroller}
        data-slot="merge-queue-view"
        className={cn(
          "transcript isolate h-full overflow-y-auto pb-safe-3",
          header && chatHeaderSurfaceClassName,
        )}
      >
        {header && <div className={chatHeaderSpaceClassName} />}
        <div className="mx-auto w-full max-w-[75rem] px-12 phone:px-3 @max-[40rem]/session-pane:px-4">
          <section
            aria-label="Merge queue"
            className="mx-auto grid w-full min-w-0 max-w-3xl gap-5 pt-4 pb-10"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControlGroup size="sm" aria-label="Merge queue view">
                <SegmentedControlButton
                  size="sm"
                  active={!history}
                  onClick={() => setHistory(false)}
                >
                  Queue
                </SegmentedControlButton>
                <SegmentedControlButton size="sm" active={history} onClick={() => setHistory(true)}>
                  History
                </SegmentedControlButton>
              </SegmentedControlGroup>
              {store.hasQueue(projectPath) && <MergeBatchStartControl projectPath={projectPath} />}
            </div>
            {history ? (
              <MergeQueueHistory projectPath={projectPath} />
            ) : (
              <>
                <MergeQueueRunningBatch projectPath={projectPath} />
                <MergeQueueNextBatch projectPath={projectPath} />
                {closing.length > 0 && (
                  <MergeQueueSection title="Merged" detail="Closing sessions">
                    <ul>
                      {closing.map((sessionId) => (
                        <MergeQueueSession key={sessionId} sessionId={sessionId} />
                      ))}
                    </ul>
                  </MergeQueueSection>
                )}
                {abandoned.length > 0 && (
                  <MergeQueueSection title="Left the queue" detail="Nobody is repairing this">
                    <ul>
                      {abandoned.map(({ sessionId, problem }) => (
                        <MergeQueueSession
                          key={sessionId}
                          sessionId={sessionId}
                          note={problem}
                          live
                        />
                      ))}
                    </ul>
                  </MergeQueueSection>
                )}
                {workers.length > 0 && (
                  <MergeQueueSection title="Working for the queue">
                    <ul>
                      {workers.map(({ sessionId, task, note }) => (
                        <MergeQueueSession
                          key={sessionId}
                          sessionId={sessionId}
                          facts={[task]}
                          note={note !== undefined && note !== task ? note : undefined}
                          live
                        />
                      ))}
                    </ul>
                  </MergeQueueSection>
                )}
                {unfinished.length > 0 && (
                  <MergeQueueSection title="Still working" detail="Joins when finished">
                    <ul>
                      {unfinished.map((sessionId) => (
                        <MergeQueueSession key={sessionId} sessionId={sessionId} live />
                      ))}
                    </ul>
                  </MergeQueueSection>
                )}
              </>
            )}
          </section>
        </div>
      </div>
      <MergeQueueReturnDialog projectPath={projectPath} />
      <MergeNowDialog projectPath={projectPath} />
      <MergeQueueAddDialog projectPath={projectPath} />
    </div>
  );
});
