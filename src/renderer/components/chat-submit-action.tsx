import { useEffect, useRef, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { PauseIcon, PlayIcon, StopAfterStepIcon, StopIcon } from "@/components/ui/icons";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { ComposerSubmitButton } from "@/components/ui/composer-submit-button";
import { TooltipBubble, useTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ChatStore } from "../stores/ChatStore";

/** Draft-bound send and stop control, isolated from the surrounding chat render. */
export const ChatSubmitAction = observer(function ChatSubmitAction({
  store,
}: {
  store: ChatStore;
}) {
  // Between turns the session takes a message like an idle one.
  const stopOnly =
    store.canStop && !store.waitsForBackground && store.configuration?.supportsQueue === false;
  const hasInput =
    store.draft.trim().length > 0 ||
    store.attachments.length > 0 ||
    store.annotations.length > 0 ||
    store.hasPendingDictation;

  return (
    <>
      {store.canSteerDraft && hasInput && (
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={!store.canSubmitDraft(store.draft)}
          onClick={() => void store.submit(store.draft, { steer: true, composer: "other" })}
        >
          Steer
        </Button>
      )}
      {!stopOnly && (!(store.loading || store.waitsForBackground) || hasInput) && (
        <ComposerSubmitButton
          data-cake-hint-key="u"
          tooltip={store.editingMessage ? "Save and regenerate" : "Send"}
          disabled={!store.canSubmitDraft(store.draft)}
        />
      )}
      {store.canStop && (stopOnly || !hasInput || store.queuePaused || store.stopsAfterStep) && (
        <StopAction key={store.id} store={store} />
      )}
    </>
  );
});

const STOP_HOLD_MS = 450;

const StopAction = observer(function StopAction({ store }: { store: ChatStore }) {
  const hasOptions =
    !store.waitsForBackground && (store.canStopAfterStep || store.canChangeQueuePause);
  const [open, setOpen] = useState(false);
  const stopRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const cancelHold = () => clearTimeout(timer.current);
  useEffect(() => cancelHold, []);
  useEffect(() => {
    if (!hasOptions) {
      cancelHold();
      setOpen(false);
    }
  }, [hasOptions]);
  const choose = (action: () => void) => () => {
    setOpen(false);
    stopRef.current?.focus();
    action();
  };

  return (
    <Popover open={open && hasOptions} onOpenChange={setOpen}>
      <IconButton
        ref={stopRef}
        // A long press must reach the timer, not select text, scroll or open the iOS callout.
        className="size-7 touch-none select-none rounded-full bg-primary text-primary-foreground [-webkit-touch-callout:none] hover:bg-primary/90"
        tooltip={
          hasOptions
            ? "Stop (hold or ↑ for options)"
            : store.waitsForBackground
              ? "Stop background work"
              : "Stop"
        }
        ariaLabel="Stop"
        aria-haspopup={hasOptions ? "menu" : undefined}
        aria-expanded={hasOptions ? open : undefined}
        aria-keyshortcuts={hasOptions ? "ArrowUp Shift+F10" : undefined}
        onPointerDown={(event) => {
          held.current = false;
          if (!hasOptions || !event.isPrimary || event.button !== 0) return;
          timer.current = setTimeout(() => {
            held.current = true;
            setOpen(true);
          }, STOP_HOLD_MS);
        }}
        onPointerUp={cancelHold}
        onPointerCancel={cancelHold}
        onPointerLeave={cancelHold}
        onContextMenu={(event) => {
          if (!hasOptions) return;
          event.preventDefault();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (!hasOptions || (event.key !== "ArrowUp" && !(event.shiftKey && event.key === "F10")))
            return;
          event.preventDefault();
          setOpen(true);
        }}
        onClick={(event) => {
          if (held.current && event.detail !== 0) {
            held.current = false;
            return;
          }
          setOpen(false);
          void store.abort();
        }}
      >
        <StopIcon />
      </IconButton>
      <PopoverContent
        anchorRef={stopRef}
        role="menu"
        aria-label="Stop options"
        side="top"
        align="end"
        className="flex flex-col p-1"
      >
        {store.canStopAfterStep && (
          <StopOption
            icon={<StopAfterStepIcon />}
            onSelect={choose(() => void store.stopAfterStep(!store.stopsAfterStep))}
          >
            {store.stopsAfterStep ? "Keep going" : "Stop after this step"}
          </StopOption>
        )}
        {store.canChangeQueuePause &&
          (store.queuePaused ? (
            <StopOption
              icon={<PlayIcon />}
              onSelect={choose(() => void store.setQueuePaused(false))}
            >
              Resume queue
            </StopOption>
          ) : (
            <StopOption
              icon={<PauseIcon />}
              unavailable={store.canPauseQueue ? undefined : "No messages waiting"}
              onSelect={choose(() => void store.setQueuePaused(true))}
            >
              Pause queue
            </StopOption>
          ))}
      </PopoverContent>
    </Popover>
  );
});

function StopOption({
  icon,
  children,
  unavailable,
  onSelect,
}: {
  icon: ReactNode;
  children: string;
  /** Why it can't be chosen now. It keeps focus and hover, so that the reason can be found. */
  unavailable?: string | undefined;
  onSelect(): void;
}) {
  const { anchor, hide, show } = useTooltip(unavailable !== undefined);
  return (
    <Button
      role="menuitem"
      variant="ghost"
      size="sm"
      className={cn(
        "w-full justify-start gap-2",
        unavailable && "opacity-45 hover:bg-transparent hover:text-muted-foreground",
      )}
      aria-disabled={unavailable ? true : undefined}
      aria-description={unavailable}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
      }}
      onBlur={hide}
      onClick={(event) => {
        if (unavailable) event.preventDefault();
        else onSelect();
      }}
    >
      {icon}
      {children}
      {unavailable &&
        anchor && (
          // Above the menu, so that it covers neither the other option nor Stop.
          <TooltipBubble
            label={unavailable}
            anchor={anchor.closest<HTMLElement>('[role="menu"]') ?? anchor}
            placement="above"
          />
        )}
    </Button>
  );
}

/** Shown from the request until the run ends. */
export const StopAfterStepNotice = observer(function StopAfterStepNotice({
  store,
}: {
  store: ChatStore;
}) {
  if (!store.stopsAfterStep) return null;
  return (
    <div className="flex items-center gap-2 px-2 pb-2 text-xs text-muted-foreground">
      <span role="status">Stops after this step</span>
      <Button
        variant="outline"
        size="sm"
        className="h-6 px-2 font-normal"
        onClick={() => void store.stopAfterStep(false)}
      >
        Keep going
      </Button>
    </div>
  );
});
