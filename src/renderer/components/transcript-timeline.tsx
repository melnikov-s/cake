import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import { useTodoReferences } from "./use-todo-references";
import { mergedSessionLabelColor } from "../../utils/session-label-color";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";

export interface TimelineMark {
  anchor: string;
  cursor?: string;
  todoId: string | undefined;
  title: string;
}

// Subscribe after the sibling list attaches. Only sticky boundaries and the
// bottom edge matter; a short final passage may never reach the sticky origin.
function useTimelineRow(listRef: RefObject<LegendListRef | null>, lastStickyIndex: number) {
  const [row, setRow] = useState(-1);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const { activeStickyIndex, isAtEnd } = list.getState();
      setRow(isAtEnd ? lastStickyIndex : activeStickyIndex);
    };
    const { listen } = list.getState();
    const unsubscribe = listen("activeStickyIndex", update);
    const unsubscribeEnd = listen("isAtEnd", update);
    update();
    return () => {
      unsubscribe();
      unsubscribeEnd();
    };
  }, [listRef, lastStickyIndex]);
  return row;
}
export const TranscriptTimeline = observer(function TranscriptTimeline({
  indexed,
  indexedCount,
  local,
  activeRows,
  todos,
  listRef,
  lastStickyIndex,
  onJump,
}: {
  indexed: readonly TimelineMark[];
  indexedCount: number;
  local: readonly TimelineMark[];
  activeRows: readonly { rowIndex: number; index: number }[];
  todos: ProjectTodosStore;
  listRef: RefObject<LegendListRef | null>;
  lastStickyIndex: number;
  onJump(mark: TimelineMark): void;
}) {
  const space = useRef<HTMLElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [capacity, setCapacity] = useState(0);
  const row = useTimelineRow(listRef, lastStickyIndex);
  useLayoutEffect(() => {
    if (!space.current || !measure.current) return;
    const nav = space.current;
    const slot = measure.current;
    const update = () => {
      const height = slot.getBoundingClientRect().height;
      setCapacity(height ? Math.floor(nav.getBoundingClientRect().height / height) : 0);
    };
    update();
    if (!("ResizeObserver" in globalThis)) return;
    const observer = new ResizeObserver(update);
    observer.observe(nav);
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
  const following = count > 1 ? Math.round((current * travel) / (count - 1)) : 0;
  const [browse, setBrowse] = useState<{ current: number; start: number }>();
  const [seek, setSeek] = useState<{ index: number; start: number }>();
  // Keep the activated button mounted while a different message window attaches
  // and reports its initial sticky row, before it scrolls to the requested heading.
  const seeking = seek && seek.index !== current;
  const start = Math.min(
    travel,
    seeking ? seek.start : browse?.current === current ? browse.start : following,
  );
  useEffect(() => {
    if (seek && !seeking) setSeek(undefined);
  }, [seek, seeking]);
  const focusBrowse = useRef(false);
  const moveWindow = (next: number, focus: boolean) => {
    const position = Math.max(0, Math.min(travel, next));
    if (position === start) return;
    focusBrowse.current = focus;
    setSeek(undefined);
    setBrowse({ current, start: position });
  };
  useLayoutEffect(() => {
    if (!focusBrowse.current) return;
    focusBrowse.current = false;
    space.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [start]);
  const visible = Array.from({ length: Math.max(0, Math.min(capacity, count - start)) }, (_, i) => {
    const index = start + i;
    return (index < indexedCount ? indexed[index] : local[index - indexedCount])!;
  });
  useTodoReferences(
    todos,
    visible.flatMap((mark) => mark.todoId ?? []),
  );
  const button =
    "relative grid h-5 w-6 shrink-0 place-items-center rounded-sm focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <nav
      ref={space}
      aria-label="Transcript timeline"
      aria-description={
        travel ? "Scroll or use Page Up, Page Down, Home and End to browse sections." : undefined
      }
      data-slot="transcript-timeline"
      data-timeline-count={count}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setSeek(undefined);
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
      className="pointer-events-none absolute inset-s-1 top-14 bottom-[calc(var(--composer-dock-height,0px)+0.5rem)] z-10 flex w-6 flex-col in-[.chat-layout-compact]:top-7"
    >
      <span ref={measure} aria-hidden className="invisible absolute h-5" />
      {visible.map((mark, index) => {
        const todo = mark.todoId ? todos.transcriptTodos.get(mark.todoId) : undefined;
        const label = todo?.title ?? mark.title;
        const picker = todo && todos.labelPickerState(todo, false);
        const color =
          picker &&
          mergedSessionLabelColor(
            (picker.labelId
              ? picker.labels.filter((entry) => entry.id === picker.labelId)
              : picker.inheritedLabels
            ).map((entry) => entry.color),
          );
        const isCurrent = start + index === current;
        return (
          <button
            key={mark.anchor}
            type="button"
            aria-label={`${mark.todoId ? "To-do" : "Topic"}: ${label}`}
            data-timeline-mark={mark.todoId ? "todo" : "topic"}
            data-timeline-index={start + index}
            aria-current={isCurrent ? "location" : undefined}
            className={`${button} group pointer-events-auto hover:z-10`}
            onClick={() => {
              if (mark.cursor) setSeek({ index: start + index, start });
              onJump(mark);
            }}
          >
            <span
              aria-hidden
              style={{ backgroundColor: color }}
              className={`h-0.5 w-3 rounded-full bg-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none ${isCurrent ? "scale-x-200 scale-y-300" : "group-hover:scale-x-[1.67] group-hover:scale-y-200 group-focus-visible:scale-x-[1.67] group-focus-visible:scale-y-200"}`}
            />
            <span
              aria-hidden
              data-slot="timeline-label"
              data-label={label}
              className="pointer-events-none invisible absolute start-full top-1/2 ms-1 w-max max-w-44 origin-left -translate-y-1/2 scale-95 rounded-md border border-border bg-popover px-2 py-1 text-left text-xs leading-snug font-medium wrap-anywhere text-popover-foreground opacity-0 shadow-sm transition-[opacity,scale,visibility] duration-150 group-hover:visible group-hover:scale-100 group-hover:opacity-100 group-focus-visible:visible group-focus-visible:scale-100 group-focus-visible:opacity-100 before:content-[attr(data-label)] motion-reduce:transition-none"
            />
          </button>
        );
      })}
    </nav>
  );
});
