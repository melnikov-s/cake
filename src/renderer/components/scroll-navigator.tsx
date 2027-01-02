import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import { useTodoReferences } from "./use-todo-references";
import { scrollNavigatorPageStart } from "../lib/scroll-navigator-page";
import type { ProjectChatScrollNavigatorStore } from "../stores/ProjectChatScrollNavigatorStore";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { ChevronDownIcon } from "./ui/icons";
import { TooltipBubble, useTooltip } from "./ui/tooltip";
import { cn } from "../lib/utils";

export interface ScrollNavigatorMark {
  anchor: string;
  cursor?: string;
  /** The last message of the section, which says whether the section was seen. */
  newest: string | undefined;
  todoId: string | undefined;
  title: string;
}

// Subscribe after the sibling list attaches. These signals only change when a
// sticky heading or a scrollport edge is crossed, not on every scroll frame.
function useActiveRow(listRef: RefObject<LegendListRef | null>, lastStickyIndex: number) {
  const [activeRow, setActiveRow] = useState(-1);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const { activeStickyIndex, isAtEnd } = list.getState();
      // A short final passage may never reach the sticky origin.
      setActiveRow(isAtEnd ? lastStickyIndex : activeStickyIndex);
    };
    const { listen } = list.getState();
    const unsubscribe = [listen("activeStickyIndex", update), listen("isAtEnd", update)];
    update();
    return () => unsubscribe.forEach((stop) => stop());
  }, [listRef, lastStickyIndex]);
  return activeRow;
}

function rowContentBottom(row: HTMLElement) {
  // Ordinary messages reserve space below the body for a floating action bar.
  // That reserve and the row's bottom gutter aren't newer conversation.
  const message = row.querySelector(
    ':scope > div > [data-part-id]:only-child > [data-slot="message"]:only-child',
  );
  if (message?.lastElementChild?.getAttribute("data-slot") === "message-actions") {
    return Math.max(
      ...Array.from(message.children, (child) =>
        child.matches('[data-slot="message-actions"], [data-slot="message-action-clearance"]')
          ? -Infinity
          : child.getBoundingClientRect().bottom,
      ),
    );
  }
  return row.getBoundingClientRect().bottom - parseFloat(getComputedStyle(row).paddingBottom);
}

function useContentBeyondView(scroller: HTMLElement | null, lastItemKey: string) {
  const [above, setAbove] = useState(false);
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const content = scroller?.querySelector(".transcript-content");
    const footer = content?.querySelector<HTMLElement>('[data-slot="transcript-footer"]');
    if (!scroller || !content || !footer) return;
    let lastItem: string | undefined;
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      const composer =
        parseFloat(getComputedStyle(scroller).getPropertyValue("--composer-dock-height")) || 0;
      const fold = scroller.getBoundingClientRect().bottom - composer;
      const bounds = footer.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(footer).paddingBottom);
      // The footer stays in flow even while the last row is virtualized away.
      // Count rendered notices, but not the blank inset reserved for the composer.
      let tail = bounds.bottom - padding;
      if (tail - bounds.top <= 0.5 && tail > fold) {
        lastItem ??= `[data-transcript-item-key="${CSS.escape(lastItemKey)}"]`;
        const lastRow = scroller.querySelector<HTMLElement>(lastItem);
        if (lastRow) tail = rowContentBottom(lastRow);
      }
      // The list's own offset counts rows added above even when nothing can scroll.
      setAbove(scroller.scrollTop > 0.5);
      // Ignore subpixel layout rounding at the fold.
      setBelow(tail - fold > 0.5);
    };
    const schedule = () => {
      frame ??= requestAnimationFrame(update);
    };
    // List size signals can precede the DOM commit. Watch the list's layout
    // writes instead, without adding an observer to its resize delivery.
    const layout = "MutationObserver" in globalThis ? new MutationObserver(schedule) : undefined;
    layout?.observe(content, { attributes: true, attributeFilter: ["style"], subtree: true });
    const resize = "ResizeObserver" in globalThis ? new ResizeObserver(schedule) : undefined;
    resize?.observe(scroller);
    resize?.observe(footer, { box: "border-box" });
    scroller.addEventListener("scroll", schedule, { passive: true });
    update();
    return () => {
      layout?.disconnect();
      resize?.disconnect();
      scroller.removeEventListener("scroll", schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [lastItemKey, scroller]);
  return { above, below };
}

function ScrollNavigatorEdge({ side, more }: { side: "top" | "bottom"; more: boolean }) {
  return (
    <span
      aria-hidden
      data-scroll-navigator-edge={side}
      data-state={more ? "more" : "boundary"}
      className="flex h-4 shrink-0 items-center justify-end pr-1 text-muted-foreground/55"
    >
      {more ? (
        <span className={side === "top" ? "rotate-180" : undefined}>
          <ChevronDownIcon size={12} />
        </span>
      ) : (
        <span className="size-1 rounded-full bg-current" />
      )}
    </span>
  );
}
export const ScrollNavigator = observer(function ScrollNavigator({
  indexed,
  indexedCount,
  local,
  activeRows,
  todos,
  navigator,
  listRef,
  scroller,
  lastItemKey,
  lastStickyIndex,
  hasEarlier,
  hasNewer,
  onReaderScroll,
  onJump,
}: {
  indexed: readonly ScrollNavigatorMark[];
  indexedCount: number;
  local: readonly ScrollNavigatorMark[];
  activeRows: readonly { rowIndex: number; index: number }[];
  todos: ProjectTodosStore;
  navigator: Pick<ProjectChatScrollNavigatorStore, "unseenIds">;
  listRef: RefObject<LegendListRef | null>;
  scroller: HTMLElement | null;
  lastItemKey: string;
  lastStickyIndex: number;
  hasEarlier: boolean;
  hasNewer: boolean;
  onReaderScroll: RefObject<(() => void) | undefined>;
  onJump(mark: ScrollNavigatorMark): void;
}) {
  const stops = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [capacity, setCapacity] = useState(0);
  const row = useActiveRow(listRef, lastStickyIndex);
  const { above, below } = useContentBeyondView(scroller, lastItemKey);
  // Reaching a loaded edge is not reaching the conversation boundary when there
  // are messages beyond it. Browsing stops does not move the transcript at all.
  const moreAbove = hasEarlier || above;
  const moreBelow = hasNewer || below;
  useLayoutEffect(() => {
    if (!stops.current || !measure.current) return;
    const space = stops.current;
    const slot = measure.current;
    const update = () => {
      const height = slot.getBoundingClientRect().height;
      setCapacity(height ? Math.floor(space.getBoundingClientRect().height / height) : 0);
    };
    update();
    if (!("ResizeObserver" in globalThis)) return;
    const observer = new ResizeObserver(update);
    observer.observe(space);
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);
  // Locate the sticky occurrence using only mapped rows for this message window.
  const heading = row < 0 ? 1 : row;
  let low = 0;
  let high = activeRows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (activeRows[mid]!.rowIndex <= heading) low = mid + 1;
    else high = mid;
  }
  const current = activeRows[Math.max(0, low - 1)]?.index ?? 0;
  const count = indexedCount + local.length;
  const travel = Math.max(0, count - capacity);
  const [followPage, setFollowPage] = useState<{ capacity: number; start: number }>();
  const [browse, setBrowse] = useState<{ current: number; keyboard: boolean; start: number }>();
  const [seek, setSeek] = useState<{ index: number; capacity: number; start: number }>();
  // Keep the activated button mounted while a different message window attaches
  // and reports its initial sticky row, before it scrolls to the requested heading.
  const seeking = seek && seek.index !== current;
  const priorPage = seek && !seeking ? seek : followPage;
  const following = scrollNavigatorPageStart(
    current,
    count,
    capacity,
    priorPage?.capacity === capacity ? priorPage.start : undefined,
  );
  if (!seeking && (followPage?.capacity !== capacity || followPage.start !== following))
    setFollowPage({ capacity, start: following });
  // A paged jump can still be settling when the reader presses Home. Keep the
  // keyboard's visible stops until the reader leaves or scrolls the transcript.
  const keyboardBrowsing = browse?.keyboard ?? false;
  const browsing = browse && (keyboardBrowsing || browse.current === current);
  const start = Math.min(travel, seeking ? seek.start : browsing ? browse.start : following);
  useEffect(() => {
    if (!keyboardBrowsing) return;
    onReaderScroll.current = () => setBrowse(undefined);
    return () => {
      onReaderScroll.current = undefined;
    };
  }, [keyboardBrowsing, onReaderScroll]);
  useEffect(() => {
    if (seek && !seeking) setSeek(undefined);
  }, [seek, seeking]);
  // An iPad matches no hover media query, also while its pencil hovers and sends pointer events.
  const [pointed, setPointed] = useState<string>();
  const tooltip = useTooltip();
  // Another page puts other marks at the same places.
  useLayoutEffect(tooltip.hide, [start, tooltip.hide]);
  const focusBrowse = useRef(false);
  const moveWindow = (next: number, focus: boolean) => {
    const position = Math.max(0, Math.min(travel, next));
    if (position === start && !focus) return;
    focusBrowse.current = focus && position !== start;
    setSeek(undefined);
    setBrowse({ current, keyboard: focus, start: position });
  };
  useLayoutEffect(() => {
    if (!focusBrowse.current) return;
    focusBrowse.current = false;
    stops.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [start]);
  const markAt = (index: number) =>
    (index < indexedCount ? indexed[index] : local[index - indexedCount])!;
  const visible = Array.from({ length: Math.max(0, Math.min(capacity, count - start)) }, (_, i) =>
    markAt(start + i),
  );
  const isNewestOfTodo = (index: number, todoId: string) => {
    for (let later = index + 1; later < count; later++)
      if (markAt(later).todoId === todoId) return false;
    return true;
  };
  useTodoReferences(
    todos,
    visible.flatMap((mark) => mark.todoId ?? []),
  );
  const labelOf = (mark: ScrollNavigatorMark) =>
    (mark.todoId && todos.transcriptTodos.get(mark.todoId)?.title) || mark.title;
  const named = visible.find((mark) => mark.anchor === tooltip.anchor?.dataset.anchor);
  const button =
    "relative flex h-5 w-6 shrink-0 items-center justify-end pr-0.5 rounded-sm focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <nav
      aria-label="Scroll Navigator"
      aria-description={[
        moreAbove ? "More conversation above." : "Start of conversation.",
        moreBelow ? "More conversation below." : "End of conversation.",
        travel ? "Scroll or use Page Up, Page Down, Home and End to browse sections." : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-slot="scroll-navigator"
      data-scroll-navigator-count={count}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setSeek(undefined);
          if (keyboardBrowsing) setBrowse(undefined);
        }
      }}
      onWheel={(event) => {
        if (event.deltaY && travel)
          moveWindow(
            start + Math.sign(event.deltaY) * Math.max(1, Math.floor(capacity / 3)),
            false,
          );
      }}
      onKeyDown={(event) => {
        if (!travel) return;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? travel
              : event.key === "PageUp"
                ? start - capacity
                : event.key === "PageDown"
                  ? start + capacity
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        moveWindow(next, true);
      }}
      // It ends above the button that scrolls to the bottom.
      // Its marks are too small to tap and its gutter belongs to the text on phones.
      className="phone:hidden pointer-events-none absolute inset-e-6 top-14 bottom-[calc(var(--composer-dock-height,0px)+3.5rem)] z-10 flex w-6 flex-col in-[.chat-layout-compact]:top-7"
    >
      <ScrollNavigatorEdge side="top" more={moreAbove} />
      <div
        ref={stops}
        data-slot="scroll-navigator-stops"
        // Reserve one cue slot without stretching the gap after the last mark.
        className="relative mb-4 flex min-h-0 flex-1 flex-col"
        onPointerLeave={() => {
          setPointed(undefined);
          tooltip.hide();
        }}
      >
        <span ref={measure} aria-hidden className="invisible absolute h-5" />
        {visible.map((mark, index) => {
          const todo = mark.todoId ? todos.transcriptTodos.get(mark.todoId) : undefined;
          const label = labelOf(mark);
          const isCurrent = start + index === current;
          const working =
            todo !== undefined &&
            todos.itemActivitySummary(todo).running > 0 &&
            isNewestOfTodo(start + index, todo.id);
          const unseen = mark.newest !== undefined && navigator.unseenIds.has(mark.newest);
          return (
            <button
              key={mark.anchor}
              type="button"
              aria-label={`${mark.todoId ? "To-do" : "Topic"}: ${label}`}
              data-scroll-navigator-mark={mark.todoId ? "todo" : "topic"}
              data-scroll-navigator-index={start + index}
              data-anchor={mark.anchor}
              data-pointed={pointed === mark.anchor || undefined}
              aria-current={isCurrent ? "location" : undefined}
              aria-description={
                [working && "Working", unseen && "New messages"].filter(Boolean).join(". ") ||
                "Seen"
              }
              data-state={working ? "working" : unseen ? "unseen" : "seen"}
              className={`${button} group pointer-events-auto`}
              onPointerEnter={(event) => {
                if (event.pointerType === "touch") return;
                setPointed(mark.anchor);
                tooltip.show(event.currentTarget);
              }}
              onPointerDown={tooltip.hide}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible"))
                  tooltip.show(event.currentTarget);
              }}
              onBlur={tooltip.hide}
              onClick={() => {
                if (mark.cursor || keyboardBrowsing)
                  setSeek({ index: start + index, capacity, start });
                setBrowse(undefined);
                onJump(mark);
              }}
            >
              <span
                aria-hidden
                className={cn(
                  "rounded-full transition-[width,height,background-color,opacity] duration-150 ease-out motion-reduce:transition-none",
                  isCurrent
                    ? "h-[2.5px] w-4 opacity-100"
                    : "h-[1.5px] w-2 group-data-pointed:w-4 group-focus-visible:w-4",
                  // The same color and pulse as a running status dot.
                  working
                    ? "bg-accent motion-safe:animate-pulse"
                    : isCurrent
                      ? "bg-foreground"
                      : unseen
                        ? "bg-success"
                        : "bg-muted-foreground/45 group-data-pointed:bg-foreground/80 group-focus-visible:bg-foreground/80",
                )}
              />
            </button>
          );
        })}
        <ScrollNavigatorEdge side="bottom" more={moreBelow} />
      </div>
      {tooltip.anchor && named && (
        <TooltipBubble
          label={labelOf(named)}
          anchor={tooltip.anchor}
          placement="left"
          wrap
          className="max-w-52 leading-snug wrap-anywhere"
        />
      )}
    </nav>
  );
});
