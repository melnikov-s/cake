import { useId, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { BackgroundWork } from "../../utils/agent-activity";
import { groupTranscriptParts, type TranscriptItem } from "../../utils/chat-transcript-items";
import { backgroundWorkSubject } from "../lib/background-work-subject";
import { cn } from "../lib/utils";
import type { CanonicalTranscriptBehavior } from "./chat-message";
import { badgeVariants } from "./ui/badge";
import { Button } from "./ui/button";
import { ChevronIcon } from "./ui/icons";
import { LoadingState } from "./ui/loading-state";
import { StatusDot, statusDotGapClassName } from "./ui/status-dot";
import { UpdateScopeContext } from "./update-scope-context";

/**
 * Work that no message from the user started, minimized to one line at its place in the chat.
 * While it runs, the line has the chat's own loading state, which then shows nowhere else.
 */
export const BackgroundWorkRow = observer(function BackgroundWorkRow({
  work,
  behavior,
  renderItem,
}: {
  work: BackgroundWork;
  behavior: CanonicalTranscriptBehavior;
  renderItem(item: TranscriptItem, index: number): ReactNode;
}) {
  const { store } = behavior;
  const contentId = useId();
  const interaction = store.transcriptInteraction;
  const open = interaction.workOpen(work);
  const running =
    store.runningBackgroundWork?.id === work.id &&
    !behavior.waitingForUser &&
    !behavior.interviews?.some((interview) => interview.requested);
  const subject = backgroundWorkSubject(work, store.id);
  const failed =
    work.failed === 0 ? undefined : work.turns === 1 ? "Failed" : `${work.failed} failed`;
  const status = [running ? "running" : !failed && "done", failed?.toLowerCase()]
    .filter(Boolean)
    .join(", ");
  return (
    <div
      data-slot="background-work"
      data-status={running ? "running" : failed ? "failed" : "done"}
      className="min-w-0"
    >
      <Button
        variant="ghost"
        iconSize="inline"
        aria-expanded={open}
        aria-controls={open ? contentId : undefined}
        aria-label={`Background work, ${status}${subject ? `: ${subject}` : ""}`}
        className={cn(
          "-ml-2.5 h-7 max-w-[calc(100%+0.625rem)] justify-start rounded-[8px] px-2.5 text-xs font-medium text-foreground hover:bg-foreground/[0.05] phone:h-11 [&_[data-slot=loading-state]>span]:text-xs",
          statusDotGapClassName,
        )}
        onClick={() => interaction.toggleWork(work)}
      >
        {running ? (
          <LoadingState label="Background work" startedAt={interaction.loadingStartedAt} />
        ) : (
          <>
            <StatusDot status={failed ? "failed" : "complete"} />
            <span className="shrink-0">Background work</span>
          </>
        )}
        {subject && (
          <span className="min-w-0 truncate font-normal text-muted-foreground">{subject}</span>
        )}
        {failed && (
          <span className={badgeVariants({ variant: "destructive", size: "xs" })}>{failed}</span>
        )}
        <ChevronIcon
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
        />
      </Button>
      {open && (
        <UpdateScopeContext value="background">
          <div
            id={contentId}
            role="group"
            aria-label="Background work"
            className="chat-layout-compact mt-2 min-w-0 border-l border-hairline pl-4 phone:pl-3 [&>:last-child]:pb-0!"
          >
            {groupTranscriptParts(
              store.hideThinking
                ? work.parts.filter((part) => part.kind !== "reasoning")
                : work.parts,
              work.id,
            ).map(renderItem)}
          </div>
        </UpdateScopeContext>
      )}
    </div>
  );
});
