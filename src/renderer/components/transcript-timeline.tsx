import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import { useTodoReferences } from "./use-todo-references";
import { mergedSessionLabelColor } from "../../utils/session-label-color";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";

export interface TimelineMark {
  key: string;
  todoId?: string;
  title: string;
  kind: "topic" | "todo";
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
  // Find the last heading at or before the sticky row. The opening spacer
  // belongs to row 1.
  const heading = row < 0 ? 1 : row;
  let low = 0;
  let high = marks.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (marks[mid]!.rowIndex <= heading) low = mid + 1;
    else high = mid;
  }
  // Map passage progress onto the available travel. The start advances by
  // at most one per passage, and both ends have a full window.
  const travel = marks.length - capacity;
  const start =
    travel > 0 && marks.length > 1
      ? Math.round((Math.max(0, low - 1) * travel) / (marks.length - 1))
      : 0;
  const visible = marks.slice(start, start + capacity);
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
      data-slot="transcript-timeline"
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
        const isCurrent = mark.rowIndex === heading;
        return (
          <button
            key={mark.key}
            type="button"
            aria-label={`${mark.kind === "todo" ? "To-do" : "Topic"}: ${label}`}
            data-timeline-mark={mark.kind}
            data-timeline-index={start + index}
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
    </nav>
  );
});
