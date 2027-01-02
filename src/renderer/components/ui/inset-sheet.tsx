import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { isTouchPress } from "@/lib/last-press";
import { Button } from "./button";

/**
 * Closes an open sheet on a finished click or tap outside it, without touching the event or focus.
 * Returns the handler that marks a press as part of the sheet. React also calls it for popovers
 * opened from the sheet, wherever they are in the DOM.
 */
function useOutsideClick(open: boolean, trigger: RefObject<HTMLElement | null>, close: () => void) {
  const inside = useRef(true);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    // The press under way when the sheet opens did not aim outside it.
    inside.current = true;
    const press = ({ target }: PointerEvent) => {
      // A dialog above the sheet can come from it and still be mounted elsewhere.
      const modal = target instanceof Element && target.closest('[aria-modal="true"]');
      inside.current = Boolean(modal && !modal.contains(trigger.current));
    };
    // A mouse click excludes scrollbar drags, and a finger's pointerup excludes scrolling.
    // iOS sends no click for plain text. Keys also click buttons, with detail 0.
    const release = (event: MouseEvent) => {
      const finished = event.type === "click" ? event.detail > 0 : isTouchPress(event);
      if (finished && !inside.current) closeRef.current();
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("pointerup", release, true);
    document.addEventListener("click", release, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("click", release, true);
    };
  }, [open, trigger]);
  return () => {
    inside.current = true;
  };
}

/**
 * A button and the list it opens, as wide as the nearest positioned ancestor and above it, so that
 * it stays inside its own pane. Only the user opens or closes it. It forgets that it was open once
 * its owner stops rendering it, so work that comes back does not open it by itself.
 */
export function InsetSheet({
  name,
  description,
  title,
  className,
  trigger,
  label,
  busy,
  onOpen,
  children,
}: {
  /** Names the button, and starts with what it shows. */
  name: string;
  description?: string;
  title?: string;
  className?: string;
  trigger: ReactNode;
  /** Names the list. */
  label: string;
  busy?: boolean;
  onOpen?(): void;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const markInside = useOutsideClick(open, button, () => setOpen(false));
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    // A popover opened from the sheet handles its own keys; React bubbles them here.
    if (!open || event.key !== "Escape") return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return (
    <>
      {/* Before its button, so that Shift+Tab from the button enters it. */}
      {open && (
        <div
          id={id}
          role="region"
          data-slot="inset-sheet"
          aria-label={label}
          aria-busy={busy}
          onPointerDownCapture={markInside}
          onKeyDown={closeOnEscape}
          className="absolute inset-x-0 bottom-full z-30 mb-1.5 max-h-[min(24rem,45dvh)] min-w-0 cursor-default overflow-y-auto overscroll-contain rounded-[12px] border border-hairline bg-popover p-1.5 text-left text-popover-foreground shadow-[inset_0_1px_0_var(--surface-rim),0_16px_40px_-10px_hsl(var(--shadow)/0.6)]"
        >
          {children(close)}
        </div>
      )}
      <Button
        ref={button}
        data-slot="inset-sheet-trigger"
        variant="ghost"
        iconSize="inline"
        className={cn(
          "h-7 shrink-0 gap-1.5 px-2 text-xs font-medium text-foreground tabular-nums touch:min-h-11 touch:min-w-11",
          className,
          open && "bg-foreground/[0.12] hover:bg-foreground/[0.12]",
        )}
        aria-label={name}
        aria-description={description}
        data-tooltip={title}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onPointerDownCapture={markInside}
        onKeyDown={closeOnEscape}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {trigger}
      </Button>
    </>
  );
}

export function InsetSheetHeading({
  label,
  count,
  actions,
}: {
  label: string;
  count: number;
  actions?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 items-center gap-2 px-2 text-xs text-muted-foreground">
      <h3 className="m-0 min-w-0 truncate font-semibold">{label}</h3>
      <span className="shrink-0 tabular-nums">{count}</span>
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/** One of several parts of a sheet. */
export function InsetSheetSection({
  children,
  ...heading
}: ComponentProps<typeof InsetSheetHeading> & { children: ReactNode }) {
  return (
    <section aria-label={heading.label} className="min-w-0 not-first:mt-2">
      <InsetSheetHeading {...heading} />
      {children}
    </section>
  );
}
