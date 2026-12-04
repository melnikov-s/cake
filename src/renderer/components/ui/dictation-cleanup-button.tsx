import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ComposerInputElement } from "../../lib/composer-input-element";
import type { ComposerCleanupOffer } from "../../stores/DictationStore";
import { IconButton } from "./icon-button";
import { SparkleIcon } from "./icons";
import { LoadingSpinner } from "./loading-state";

function textareaTail(element: HTMLTextAreaElement, end: number): DOMRect | undefined {
  const style = getComputedStyle(element);
  const bounds = element.getBoundingClientRect();
  // Measure a real Range in a wrapping mirror, without mutating the editor or its selection.
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    left: `${bounds.left + element.clientLeft - element.scrollLeft}px`,
    top: `${bounds.top + element.clientTop - element.scrollTop}px`,
    width: `${element.clientWidth}px`,
    padding: style.padding,
    font: style.font,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
    textIndent: style.textIndent,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
  });
  const text = document.createTextNode(element.value);
  mirror.append(text);
  document.body.append(mirror);
  try {
    const range = document.createRange();
    range.setStart(text, end);
    range.collapse(true);
    return range.getBoundingClientRect?.();
  } finally {
    mirror.remove();
  }
}

export function DictationCleanupButton({
  anchor,
  offer,
  onCleanup,
  referenceTail,
}: {
  anchor: RefObject<ComposerInputElement | null>;
  offer: ComposerCleanupOffer;
  onCleanup(): void;
  referenceTail?(element: ComposerInputElement, end: number): DOMRect | undefined;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const { span, status } = offer;
  useLayoutEffect(() => {
    const element = anchor.current;
    const overlay = frame.current;
    if (!element || !overlay || element.value !== span.value) return;
    const measure = () => {
      const end = span.value.slice(0, span.end).trimEnd().length;
      const tail =
        element instanceof HTMLTextAreaElement
          ? textareaTail(element, end)
          : referenceTail?.(element, end);
      const bounds = element.getBoundingClientRect();
      if (!tail || !tail.height || tail.bottom <= bounds.top || tail.top >= bounds.bottom) {
        setPosition(undefined);
        return;
      }
      const origin = overlay.getBoundingClientRect();
      const roomAfter = tail.right + 27 <= bounds.left + element.clientWidth;
      const suffixOnLine = span.value.slice(span.end).split("\n", 1)[0]?.trim();
      const onTailLine = roomAfter && !suffixOnLine;
      // Float just below the tail if the last line has no room or typed text follows.
      setPosition({
        left: Math.max(
          0,
          Math.min(tail.right + (onTailLine ? 4 : 0), bounds.right - 22) - origin.left,
        ),
        top: (onTailLine ? (tail.bottom + tail.top) / 2 - 10 : tail.bottom + 1) - origin.top,
      });
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    element.addEventListener("scroll", measure);
    return () => {
      resize.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [anchor, referenceTail, span]);
  const cleaning = status === "cleaning";
  const label = cleaning
    ? "Cleaning dictation"
    : status === "failed"
      ? "Retry dictation cleanup"
      : "Clean up dictation";
  return (
    <div ref={frame} className="pointer-events-none absolute inset-0 z-10">
      {position && (
        <IconButton
          data-slot="dictation-cleanup"
          data-dictation-target={offer.targetId}
          tooltip={label}
          aria-disabled={cleaning || undefined}
          aria-busy={cleaning || undefined}
          tabIndex={cleaning ? -1 : undefined}
          style={position}
          className="pointer-events-auto absolute size-5 border border-border bg-card shadow-2xs"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (cleaning) return;
            // Keyboard activation returns focus to the editor before the button disappears.
            if (document.activeElement === event.currentTarget) anchor.current?.focus();
            onCleanup();
          }}
        >
          {cleaning ? <LoadingSpinner label={label} /> : <SparkleIcon />}
        </IconButton>
      )}
    </div>
  );
}
