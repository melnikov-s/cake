import { useState, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import { useTranscriptScrollbar } from "../../hooks/use-transcript-scrollbar";
import { useTimeLeft } from "../../lib/merge-queue-status";
import { cn } from "../../lib/utils";
import { RootStore } from "../../stores/RootStore";
import { ChatHeader, chatHeaderSpaceClassName, chatHeaderSurfaceClassName } from "../chat-header";
import { MetaList } from "../ui/meta-list";
import { MergeQueueHistory } from "./merge-queue-history";
import { MergeQueueNextBatch } from "./merge-queue-next-batch";
import { MergeQueueProblems } from "./merge-queue-problems";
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
  const left = useTimeLeft(store.queue(projectPath).startsAt);
  const { title, facts, countsDown } = store.state(projectPath, left);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  useTranscriptScrollbar(scroller);
  // The running batch shows its own agent.
  const { agentSessionId, closing = [] } = store.queue(projectPath);
  const workers = store
    .workers(projectPath)
    .filter((worker) => worker.sessionId !== agentSessionId);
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
            className="mx-auto grid w-full max-w-3xl gap-7 pt-4 pb-10"
          >
            <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
              <div className="min-w-0 flex-1 basis-56">
                <h1 className="text-base font-semibold tracking-tight tabular-nums">
                  {/* Read out every second, a countdown would talk over everything else. */}
                  <span role="status" aria-live={countsDown ? "off" : undefined}>
                    {title}
                  </span>
                </h1>
                {facts.length > 0 && (
                  <MetaList className="text-xs text-muted-foreground" items={facts} />
                )}
              </div>
              {store.hasQueue(projectPath) && <MergeBatchStartControl projectPath={projectPath} />}
            </header>
            <MergeQueueProblems projectPath={projectPath} />
            <MergeQueueRunningBatch projectPath={projectPath} />
            {closing.length > 0 && (
              <MergeQueueSection title="Merged" detail="Closing sessions">
                <ul>
                  {closing.map((sessionId) => (
                    <MergeQueueSession key={sessionId} sessionId={sessionId} />
                  ))}
                </ul>
              </MergeQueueSection>
            )}
            <MergeQueueNextBatch projectPath={projectPath} />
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
            <MergeQueueHistory projectPath={projectPath} />
          </section>
        </div>
      </div>
      <MergeQueueReturnDialog projectPath={projectPath} />
    </div>
  );
});
