import { useLayoutEffect, useRef, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { selectionActionPosition } from "../lib/selection-action-position";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

/** Floating actions beside selected text. The caller decides when a selection qualifies. */
export function TextSelectionPill({
  ref,
  range,
  backwards,
  onDismiss,
  onAnnotate,
  onChat,
}: {
  ref?: RefObject<HTMLDivElement | null>;
  range: Range;
  backwards: boolean;
  onDismiss(): void;
  onAnnotate?(): void;
  onChat?(): void;
}) {
  const pill = useRef<HTMLDivElement | null>(null);
  const dismiss = useRef(onDismiss);
  useLayoutEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);

  useLayoutEffect(() => {
    if (!pill.current) return;
    const lines = range.getClientRects();
    const bounds = range.getBoundingClientRect();
    const end = lines[backwards ? 0 : lines.length - 1] ?? bounds;
    const { left, top } = selectionActionPosition(
      bounds,
      end,
      backwards,
      pill.current.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
    );
    pill.current.style.left = `${left}px`;
    pill.current.style.top = `${top}px`;
    const close = () => dismiss.current();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [range, backwards]);

  return (
    <SelectionActions
      ref={(element) => {
        pill.current = element;
        if (ref) ref.current = element;
      }}
      onAnnotate={onAnnotate}
      onChat={onChat}
    />
  );
}

/** The actions themselves. The caller sets `left` and `top`. */
export function SelectionActions({
  ref,
  touch = false,
  onAnnotate,
  onChat,
}: {
  ref: Ref<HTMLDivElement>;
  touch?: boolean;
  onAnnotate?(): void;
  onChat?(): void;
}) {
  function button(label: string, action: () => void) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className={cn(
          "rounded-full px-3 text-popover-foreground",
          touch && "min-h-11 touch-manipulation px-4 text-sm",
        )}
        onClick={action}
      >
        {label}
      </Button>
    );
  }
  return createPortal(
    <div
      ref={ref}
      role="group"
      aria-label="Text selection"
      onMouseDown={(event) => event.preventDefault()}
      className="fixed z-50 flex w-max items-center rounded-full border border-border bg-popover/95 p-0.5 shadow-lg backdrop-blur-md select-none [-webkit-app-region:no-drag]"
    >
      {onAnnotate && button("Add annotation", onAnnotate)}
      {onAnnotate && onChat && <span className="h-4 w-px bg-border" />}
      {onChat && button("Chat about this", onChat)}
    </div>,
    document.body,
  );
}
