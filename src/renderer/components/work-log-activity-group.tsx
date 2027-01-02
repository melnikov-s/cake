import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useStickToBottom } from "use-stick-to-bottom";
import { observer } from "r-state-tree/react";
import { LegendList } from "@legendapp/list/react";
import { WorkLogDiff } from "@/components/ai-elements/work-log-diff";
import { CopyFilePathButton } from "./copy-file-path-button";
import { ImagePreview } from "@/components/image-preview";
import { toolImageCaption, toolImagesAreConversationResults } from "../../utils/cake-tool";
import { StatusDot, statusDotGapClassName } from "@/components/ui/status-dot";
import { ChevronIcon } from "@/components/ui/icons";
import { WorkLogActivityTrigger } from "@/components/work-log-activity-trigger";
import { toolDisplayTitle } from "@/lib/tool-presentation";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { isCompactedWorkLogPart } from "../../utils/work-log-groups";
import { cn } from "../lib/utils";
import { combineSubagentWorkLogParts } from "../lib/subagent-work-log";
import { useArrivals } from "../hooks/use-arrivals";
import type { CanonicalTranscriptBehavior } from "./chat-message";
import { TranscriptPart } from "./chat-transcript-part";
import { InlineArtifactContext } from "./inline-artifact-context";
import { toolImageKey } from "../lib/conversation-files";
import { WorkLogRunTimer } from "./work-log-run-timer";

interface WorkLogScrollState {
  atBottom: boolean;
  top: number;
}

function saveScrollState(element: HTMLDivElement): WorkLogScrollState {
  return {
    atBottom: element.scrollHeight - element.clientHeight - element.scrollTop <= 1,
    top: element.scrollTop,
  };
}

function restoreScrollState(element: HTMLDivElement, state: WorkLogScrollState | undefined) {
  if (!state) return;
  requestAnimationFrame(() => {
    if (!element.isConnected) return;
    element.scrollTop = state.atBottom ? element.scrollHeight : state.top;
  });
}

/**
 * Virtualizes long work logs inside their own scroll area. The log's stick-to-bottom
 * owns that area's position, so the list never compensates scrolling itself.
 */
function WorkLogList<Item extends { id: string }>({
  scrollElement,
  items,
  renderItem,
}: {
  scrollElement: HTMLElement;
  items: readonly Item[];
  renderItem(item: Item): ReactNode;
}) {
  return (
    <LegendList<Item>
      scrollElement={scrollElement}
      data={items}
      extraData={renderItem}
      keyExtractor={(item) => item.id}
      renderItem={({ item, index }) => (
        <div
          className="work-log-step relative min-w-0 pb-1"
          data-first={index === 0 || undefined}
          data-last={index === items.length - 1 || undefined}
        >
          {renderItem(item)}
        </div>
      )}
      recycleItems={false}
      estimatedItemSize={36}
      maintainVisibleContentPosition={false}
    />
  );
}

const thinkingTitle = "Thinking…";
const undisclosedTitle = "Reasoning details not exposed";

/**
 * The title a log on screen just changed from, until its transition ends. Mounting a row,
 * or reusing it for another log (history paging renumbers groups), is not a change.
 */
function useTitleChange(logId: string | undefined, title: string, live: boolean) {
  const [shown, setShown] = useState<{
    logId: string | undefined;
    title: string;
    previous?: string;
  }>({ logId, title });
  if (shown.logId !== logId || shown.title !== title)
    setShown({
      logId,
      title,
      previous: live && shown.logId === logId ? shown.title : undefined,
    });
  return { previous: shown.previous, settle: () => setShown({ logId, title }) };
}

/** The previous title fades out in place, out of layout, while the new one arrives. */
function WorkLogTitle({
  title,
  previous,
  onSettled,
  className,
}: {
  title: string;
  previous: string | undefined;
  onSettled(): void;
  className?: string;
}) {
  return (
    <span className={cn("relative", className)}>
      <span
        key={title}
        className={cn("block truncate", previous && "motion-safe:animate-arrive")}
        onAnimationEnd={onSettled}
      >
        {title}
      </span>
      {/* The long title would run across the grey text that takes its place. */}
      {previous && previous !== undisclosedTitle && (
        <span
          key={`previous-${previous}`}
          aria-hidden="true"
          className={cn(
            "absolute top-0 left-0 hidden whitespace-nowrap motion-safe:block motion-safe:animate-fade-out",
            previous === thinkingTitle && "text-muted-foreground",
          )}
        >
          {previous}
        </span>
      )}
    </span>
  );
}

/** Runs the pulse on the document clock, so a dot that remounts with its row does not restart. */
function syncPulse(dot: HTMLSpanElement | null) {
  if (!dot || !("getAnimations" in dot)) return;
  for (const animation of dot.getAnimations()) animation.startTime = 0;
}

export const ActivityGroup = observer(function ActivityGroup({
  groupId,
  parts,
  behavior,
}: {
  groupId: string;
  parts: UiPart[];
  behavior: CanonicalTranscriptBehavior;
}) {
  const compacted = parts.length > 0 && parts.every(isCompactedWorkLogPart);
  const changeSummary = behavior.store.workLogPresentation.changeSummary(parts);
  const hasDiff = changeSummary.editCount > 0;
  const viewMode = behavior.store.workLogPresentation.viewMode;
  const showDiff = hasDiff && (viewMode === "diff" || viewMode === "auto");
  const open = behavior.store.workLogPresentation.groupOpen(groupId, hasDiff);
  const stepsOpen = behavior.store.workLogPresentation.stepsOpen(groupId);
  const [logElement, setLogElement] = useState<HTMLDivElement | null>(null);
  const logScrollState = useRef<WorkLogScrollState | undefined>(undefined);
  const diffScrollState = useRef<WorkLogScrollState | undefined>(undefined);
  const currentLogElement = useRef<HTMLDivElement | null>(null);
  const currentDiffElement = useRef<HTMLDivElement | null>(null);
  const { scrollRef: logScrollRef, contentRef: logContentRef } = useStickToBottom({
    initial: "instant",
    resize: "instant",
  });
  const { scrollRef: diffScrollRef, contentRef: diffContentRef } = useStickToBottom({
    initial: "instant",
    resize: "instant",
  });
  const attachLog = useCallback(
    (element: HTMLDivElement | null) => {
      if (currentLogElement.current)
        logScrollState.current = saveScrollState(currentLogElement.current);
      currentLogElement.current = element;
      logScrollRef(element);
      setLogElement(element);
      if (element) restoreScrollState(element, logScrollState.current);
    },
    [logScrollRef],
  );
  const attachDiff = useCallback(
    (element: HTMLDivElement | null) => {
      if (currentDiffElement.current)
        diffScrollState.current = saveScrollState(currentDiffElement.current);
      currentDiffElement.current = element;
      diffScrollRef(element);
      if (element) restoreScrollState(element, diffScrollState.current);
    },
    [diffScrollRef],
  );
  const workLogItems = useMemo(() => combineSubagentWorkLogParts(parts), [parts]);
  const isArriving = useArrivals(
    workLogItems.map((item) => item.id),
    groupId,
  );
  const tools = useMemo(
    () =>
      workLogItems.filter((part) => part.kind === "tool" || part.kind === "subagent-work-log")
        .length,
    [workLogItems],
  );
  const reasoningParts = parts.filter(
    (part): part is Extract<UiPart, { kind: "reasoning" }> => part.kind === "reasoning",
  );
  const reasoningHasContent = reasoningParts.some((part) => Boolean(part.text.trim()));
  const reasoningIsStreaming = reasoningParts.some((part) => part.status === "streaming");
  const toolParts = useMemo(
    () => parts.filter((part): part is Extract<UiPart, { kind: "tool" }> => part.kind === "tool"),
    [parts],
  );
  const latestGroupPart = parts.at(-1);
  const latestTranscriptPart = behavior.store.parts.at(-1);
  const turnIsChurning =
    behavior.store.liveWorkPossible &&
    !behavior.waitingForUser &&
    !behavior.interviews?.some((interview) => interview.requested);
  const waitingForNextPart =
    !compacted &&
    turnIsChurning &&
    latestGroupPart !== undefined &&
    latestGroupPart.id === latestTranscriptPart?.id;
  const activityIsRunning =
    reasoningIsStreaming ||
    toolParts.some((part) => part.state === "running") ||
    waitingForNextPart;
  const activityLabel =
    changeSummary.editCount > 0
      ? `${changeSummary.editCount} ${changeSummary.editCount === 1 ? "edit" : "edits"}, +${changeSummary.additions} −${changeSummary.deletions}`
      : tools > 0
        ? `${tools} tool ${tools === 1 ? "call" : "calls"}`
        : undefined;
  const reasoningOnly = !compacted && activityLabel === undefined;
  const label = reasoningOnly
    ? undefined
    : compacted
      ? (activityLabel ?? "Reasoning")
      : `${reasoningHasContent ? "Reasoning, " : ""}${activityLabel}`;
  const activityCountLabel =
    tools === 0
      ? "Reasoning"
      : `${tools} tool ${tools === 1 ? "call" : "calls"}${reasoningHasContent ? " and reasoning" : ""}`;
  const latestPart = parts.at(-1);
  const latestAction = activityIsRunning
    ? latestPart?.kind === "tool"
      ? toolDisplayTitle(latestPart, false, behavior.workspacePath)
      : latestPart?.kind === "reasoning"
        ? latestPart.status === "streaming"
          ? thinkingTitle
          : reasoningOnly
            ? undefined
            : "Reasoning"
        : undefined
    : undefined;
  const collapsedAction = open ? undefined : latestAction;
  const firstPartId = parts[0]?.id;
  const lastPartId = parts.at(-1)?.id;
  const live = behavior.store.liveWorkPossible;
  const hasDetails = tools > 0 || reasoningHasContent;
  const title = hasDetails
    ? compacted
      ? "Compacted work log"
      : reasoningOnly
        ? "Reasoning"
        : "Work log"
    : compacted
      ? "Compacted work log. Reasoning is not available."
      : reasoningIsStreaming
        ? thinkingTitle
        : undisclosedTitle;
  const titleChange = useTitleChange(firstPartId, title, live);
  const renderWorkLogItem = (item: (typeof workLogItems)[number], omitToolDiff = false) => (
    <div className={cn("min-w-0", isArriving(item.id) && "motion-safe:animate-arrive")}>
      {item.kind === "subagent-work-log" ? (
        <TranscriptPart
          part={item.latest}
          subagentParts={item.parts}
          subagentStartPart={item.start}
          live={live}
          behavior={behavior}
          workLogItem
          omitToolDiff={omitToolDiff}
        />
      ) : (
        <TranscriptPart
          part={item}
          live={live}
          behavior={behavior}
          workLogItem
          omitToolDiff={omitToolDiff}
        />
      )}
    </div>
  );
  if (!hasDetails)
    return (
      <div
        data-slot="activity-group"
        data-origin={compacted ? "compacted" : "current"}
        className={cn(
          "inline-flex max-w-full items-center rounded-[8px] px-2.5 py-1.5 -ml-2.5 text-xs font-medium text-muted-foreground",
          statusDotGapClassName,
          compacted && "opacity-75",
        )}
        role="status"
      >
        <StatusDot ref={syncPulse} status={activityIsRunning ? "running" : "complete"} />
        <WorkLogTitle
          title={title}
          previous={titleChange.previous}
          onSettled={titleChange.settle}
          className="min-w-0"
        />
        {firstPartId && lastPartId && (
          <WorkLogRunTimer store={behavior.store} startPartId={firstPartId} partId={lastPartId} />
        )}
      </div>
    );
  const workLog = (
    <details
      data-slot="activity-group"
      data-origin={compacted ? "compacted" : "current"}
      className={cn("min-w-0", compacted && "text-muted-foreground opacity-80")}
      open={open}
    >
      <summary
        className={cn(
          "inline-flex max-w-full cursor-pointer select-none items-center rounded-[8px] px-2.5 py-1.5 -ml-2.5 text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.05] [&::-webkit-details-marker]:hidden",
          statusDotGapClassName,
          compacted && "text-muted-foreground",
        )}
        onClick={(event) => {
          event.preventDefault();
          behavior.store.workLogPresentation.setGroupOpen(groupId, !open);
        }}
      >
        <StatusDot ref={syncPulse} status={activityIsRunning ? "running" : "complete"} />
        <WorkLogTitle
          title={title}
          previous={titleChange.previous}
          onSettled={titleChange.settle}
          className="shrink-0"
        />
        {(label || collapsedAction) && (
          <small
            key={title}
            className={cn(
              "ml-1 min-w-0 truncate font-normal text-muted-foreground",
              titleChange.previous && "motion-safe:animate-arrive",
            )}
          >
            {label}
            {collapsedAction && (
              // Fade for a new action, not for each chunk of its streamed arguments.
              <span
                key={latestPart?.id}
                className={cn("motion-safe:animate-fade-in", label && "ml-2")}
              >
                {collapsedAction}
              </span>
            )}
          </small>
        )}
        <ChevronIcon
          className={cn(
            "ml-0.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
        />
      </summary>
      {open &&
        (showDiff ? (
          <div
            data-slot="work-log-content"
            className="mt-2 flex max-h-[32rem] min-h-0 flex-col overflow-hidden rounded-[10px] border border-hairline bg-card/60"
          >
            <div className="z-1 shrink-0 overflow-hidden border-b border-hairline-subtle bg-card/80">
              <WorkLogActivityTrigger
                store={behavior.store}
                firstPartId={firstPartId}
                lastPartId={lastPartId}
                activityCountLabel={activityCountLabel}
                open={stepsOpen}
                onToggle={() =>
                  behavior.store.workLogPresentation.setStepsOpen(groupId, !stepsOpen)
                }
              />
            </div>
            {stepsOpen && (
              <div
                ref={attachLog}
                data-slot="work-log-scroll"
                className="max-h-64 min-h-0 shrink-0 overflow-y-auto border-b border-border bg-muted/20 px-2.5 py-1.5"
              >
                <div ref={logContentRef} className="min-w-0">
                  {logElement && (
                    <WorkLogList
                      scrollElement={logElement}
                      items={workLogItems}
                      renderItem={(item) => renderWorkLogItem(item, true)}
                    />
                  )}
                </div>
              </div>
            )}
            <div
              ref={attachDiff}
              data-slot="work-log-diff-scroll"
              className="min-h-0 shrink overflow-x-hidden overflow-y-auto"
            >
              <div ref={diffContentRef} className="min-w-0">
                <WorkLogDiff
                  parts={parts}
                  streaming={activityIsRunning}
                  onOpenSourceLocation={behavior.openSourceLocation}
                  workspacePath={behavior.workspacePath}
                  changeClassName="rounded-none border-x-0 border-t-0 last:border-b-0"
                  headerClassName="top-0 bg-card"
                />
              </div>
            </div>
          </div>
        ) : (
          <div
            ref={attachLog}
            data-slot="work-log-content"
            className="mt-1.5 ml-3.5 max-h-[32rem] overflow-y-auto py-0.5"
          >
            <div ref={logContentRef} className="min-w-0">
              {logElement && (
                <WorkLogList
                  scrollElement={logElement}
                  items={workLogItems}
                  renderItem={(item) => renderWorkLogItem(item)}
                />
              )}
            </div>
          </div>
        ))}
    </details>
  );
  return (
    <>
      {workLog}
      {/* Result images stay visible outside the log with their part identity; inspection images render inside their tool entry. */}
      {toolParts.filter(toolImagesAreConversationResults).flatMap(
        (part) =>
          part.outputContent?.flatMap((item, index) =>
            item.type === "image"
              ? [
                  <figure
                    key={`${part.id}-image-${index}`}
                    data-part-id={part.id}
                    data-slot="tool-output-image"
                    className={cn(
                      "mt-3 overflow-hidden rounded-xl border border-border bg-card",
                      part.name === "image_generation" && "w-fit max-w-full",
                    )}
                  >
                    <InlineArtifactContext
                      value={{ conversationId: behavior.store.id, partId: part.id, behavior }}
                    >
                      <ImagePreview
                        file={toolImageKey(part.id, index)}
                        src={`data:${item.mimeType};base64,${item.data}`}
                        alt={toolImageCaption(part) ?? `Tool output image ${index + 1}`}
                        {...(part.name === "image_generation"
                          ? {
                              imageClassName: "max-h-[36vh] object-contain",
                              className: "flex w-full justify-center",
                            }
                          : null)}
                      />
                    </InlineArtifactContext>
                    {toolImageCaption(part) && (
                      <figcaption className="group/path flex items-center gap-1 px-3 py-2 text-xs break-all text-muted-foreground">
                        {toolImageCaption(part)}
                        {part.name === "image_generation" && part.filePath ? (
                          <CopyFilePathButton path={part.filePath} />
                        ) : null}
                      </figcaption>
                    )}
                  </figure>,
                ]
              : [],
          ) ?? [],
      )}
    </>
  );
});
