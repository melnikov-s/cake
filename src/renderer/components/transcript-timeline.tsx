import { useLayoutEffect, useRef, useState } from "react";
import { ChevronIcon } from "./ui/icons";
import { transcriptTitle } from "../../utils/transcript-title";
import type { TranscriptItem } from "./chat-transcript-items";

export interface TimelineMark {
  key: string;
  kind: "topic" | "message" | "tool";
  item: TranscriptItem;
  title?: string;
}

function nameFor({ kind, item, title }: TimelineMark) {
  if (kind === "topic") return { prefix: "Topic", label: title ?? "Conversation" };
  if (kind === "tool") {
    return {
      prefix: "Tool",
      label: item.kind === "tool" ? item.name : "Tool activity",
    };
  }
  if (item.kind === "text") {
    return {
      prefix:
        item.crossSession || item.subagentReport || item.agentSource
          ? "Incoming"
          : item.role === "user"
            ? "You"
            : "Assistant",
      label: transcriptTitle(item.text, 64) || "Message",
    };
  }
  return { prefix: "Message", label: "Message" };
}

/** A fixed left-gutter overview, independent of the measured transcript rows and scrolling. */
export function TranscriptTimeline({
  marks,
  onJump,
}: {
  marks: readonly TimelineMark[];
  onJump(mark: TimelineMark): void;
}) {
  const space = useRef<HTMLElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [capacity, setCapacity] = useState(0);
  const [offset, setOffset] = useState(0);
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
  const last = Math.floor((marks.length - 1) / size) * size;
  const start = Math.min(offset, last);
  const step = (direction: number) =>
    setOffset(Math.max(0, Math.min(last, start + direction * size)));
  const button =
    "relative grid h-5 w-6 shrink-0 place-items-center rounded-sm hover:bg-muted focus-visible:z-10 focus-visible:bg-muted focus-visible:outline-2 focus-visible:outline-ring";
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
            <button
              type="button"
              className={`${button} pointer-events-auto text-muted-foreground aria-disabled:opacity-30`}
              aria-label="Earlier timeline marks"
              aria-disabled={start === 0}
              onClick={() => step(-1)}
            >
              <ChevronIcon className="rotate-180" />
            </button>
          )}
          {marks.slice(start, start + size).map((mark) => {
            const { label, prefix } = nameFor(mark);
            return (
              <button
                key={mark.key}
                type="button"
                aria-label={`${prefix}: ${label}`}
                data-timeline-mark={mark.kind}
                className={`${button} group pointer-events-auto hover:z-10`}
                onClick={() => onJump(mark)}
              >
                <span
                  aria-hidden
                  className={
                    mark.kind === "topic"
                      ? "h-0.5 w-3 origin-left rounded-full bg-muted-foreground/80 transition-transform group-hover:scale-x-125 group-focus-visible:scale-x-125 motion-reduce:transition-none"
                      : mark.kind === "tool"
                        ? "size-1.5 rotate-45 rounded-[1px] border border-muted-foreground/70"
                        : "size-1 rounded-full bg-muted-foreground/55"
                  }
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
              className={`${button} pointer-events-auto text-muted-foreground aria-disabled:opacity-30`}
              aria-label="Later timeline marks"
              aria-disabled={start === last}
              onClick={() => step(1)}
            >
              <ChevronIcon />
            </button>
          )}
        </>
      )}
    </nav>
  );
}
