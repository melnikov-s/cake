import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { mergedSessionLabelColor } from "../../utils/session-label-color";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { ChevronIcon } from "./ui/icons";
export interface TimelineMark {
  key: string;
  todo: ProjectTodo;
  rowIndex: number;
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
  marks,
  todos,
  listRef,
  lastStickyIndex,
  onJump,
}: {
  marks: readonly TimelineMark[];
  todos: ProjectTodosStore;
  listRef: RefObject<LegendListRef | null>;
  lastStickyIndex: number;
  onJump(mark: TimelineMark): void;
}) {
  const space = useRef<HTMLElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [capacity, setCapacity] = useState(0);
  const row = useTimelineRow(listRef, lastStickyIndex);
  // Before the first heading pins, count its opening spacer. Section-end
  // sentinels deliberately match no mark.
  const active = marks.findIndex((mark) => mark.rowIndex === (row < 0 ? 1 : row));
  const activeKey = marks[active]?.key;
  const [page, setPage] = useState(0);
  useLayoutEffect(() => {
    if (!space.current || !measure.current) return;
    const nav = space.current;
    const slot = measure.current;
    const update = () => {
      const height = slot.offsetHeight;
      setCapacity(height ? Math.min(24, Math.floor(nav.clientHeight / height)) : 0);
    };
    update();
    if (!("ResizeObserver" in globalThis)) return;
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);
  const paged = marks.length > capacity;
  const size = Math.max(1, capacity - (paged ? 2 : 0));
  const last = Math.floor((marks.length - 1) / size);
  const current = Math.min(page, last);
  const start = current * size;
  const activePage = Math.floor(active / size);
  // Browsing other pages is independent until the reader changes passages.
  useLayoutEffect(() => {
    if (activeKey !== undefined) setPage(activePage);
  }, [activeKey, activePage]);
  const step = (direction: number) => setPage(Math.max(0, Math.min(last, current + direction)));
  const button =
    "relative grid h-5 w-6 shrink-0 place-items-center rounded-sm focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <nav
      ref={space}
      aria-label="Transcript timeline"
      data-slot="transcript-timeline"
      className="pointer-events-none absolute inset-s-1 top-14 bottom-[calc(var(--composer-dock-height,0px)+0.5rem)] z-10 flex w-6 flex-col in-[.chat-layout-compact]:top-7"
    >
      <span ref={measure} aria-hidden className="invisible absolute h-5" />
      {capacity >= (paged ? 3 : 1) && (
        <>
          {paged && (
            <span className="absolute bottom-full mb-0.5 self-center whitespace-nowrap text-xs font-medium tabular-nums text-muted-foreground">
              {current + 1}/{last + 1}
            </span>
          )}
          {paged && (
            <button
              type="button"
              className={`${button} pointer-events-auto hover:bg-muted aria-disabled:opacity-30 ${activePage >= 0 && activePage < current ? "text-accent" : "text-muted-foreground"}`}
              aria-label="Earlier timeline marks"
              aria-disabled={start === 0}
              onClick={() => step(-1)}
            >
              <ChevronIcon className="rotate-180" />
            </button>
          )}
          {marks.slice(start, start + size).map((mark) => {
            const label = mark.todo.title;
            const { labelId, labels, inheritedLabels } = todos.labelPickerState(mark.todo, false);
            const color = mergedSessionLabelColor(
              (labelId ? labels.filter((entry) => entry.id === labelId) : inheritedLabels).map(
                (entry) => entry.color,
              ),
            );
            const isCurrent = mark.key === activeKey;
            return (
              <button
                key={mark.key}
                type="button"
                aria-label={`To-do: ${label}`}
                data-timeline-mark="todo"
                aria-current={isCurrent ? "location" : undefined}
                className={`${button} group pointer-events-auto hover:z-10`}
                onClick={() => onJump(mark)}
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
          {paged && (
            <button
              type="button"
              className={`${button} pointer-events-auto hover:bg-muted aria-disabled:opacity-30 ${activePage > current ? "text-accent" : "text-muted-foreground"}`}
              aria-label="Later timeline marks"
              aria-disabled={current === last}
              onClick={() => step(1)}
            >
              <ChevronIcon />
            </button>
          )}
        </>
      )}
    </nav>
  );
});
