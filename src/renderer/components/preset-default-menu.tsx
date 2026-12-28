import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import {
  clockTime,
  presetDefaultLabel,
  tomorrowMorning,
  weekdayClockTime,
} from "../lib/preset-default-label";
import { localSnoozeDateTime, snoozeTimeZone } from "../lib/project-todo-snooze";
import { cn } from "../lib/utils";
import type { ModelPresetSettingsStore } from "../stores/ModelPresetSettingsStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { DateTimePicker } from "./ui/date-time-picker";
import { IconButton } from "./ui/icon-button";
import { ChevronDownIcon, MoreIcon } from "./ui/icons";
import { calculatePopoverPosition } from "./ui/popover";

const FIVE_HOURS = 5 * 60 * 60_000;

/** Says where a preset stands among the defaults, and opens the menu that changes it. `compact`
 * leaves room for the preset by showing words only when it has a place among them. */
export const PresetDefaultButton = observer(function PresetDefaultButton({
  preset,
  defaults,
  open,
  compact = false,
  onOpen,
}: {
  preset: ModelPreset;
  defaults: ModelPresetSettingsStore;
  open: boolean;
  compact?: boolean;
  onOpen(anchor: HTMLElement): void;
}) {
  const status = defaults.defaultStatus(preset.id);
  const label = presetDefaultLabel(status);
  const current = status?.kind === "current";
  // With nothing to fall back to, the go-to is already what every choice would lead to.
  if (current && status.goTo)
    return <span className="shrink-0 px-1.5 text-xs text-muted-foreground">{label}</span>;
  if (compact && !status)
    return (
      <IconButton
        tooltip={label}
        ariaLabel={`${preset.name}: ${label}`}
        iconSize="inline"
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn("size-6", open && "bg-muted")}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <MoreIcon />
      </IconButton>
    );
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={`${preset.name}: ${label}`}
      className={cn(
        "h-6 shrink-0 gap-0.5 rounded-sm px-1.5 text-xs font-normal",
        current ? "text-accent" : status ? "text-foreground" : "text-muted-foreground",
        open && "bg-muted",
      )}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {label}
      <ChevronDownIcon size={13} />
    </Button>
  );
});

function MenuItem({
  children,
  detail,
  onClick,
}: {
  children: ReactNode;
  detail?: string;
  onClick(): void;
}) {
  return (
    <Button
      variant="ghost"
      role="menuitem"
      type="button"
      tabIndex={-1}
      className="h-7 w-full justify-between gap-4 rounded-sm px-2 text-xs font-normal focus:bg-muted focus-visible:ring-0 active:scale-100"
      onMouseMove={(event) => event.currentTarget.focus()}
      onClick={onClick}
    >
      {children}
      {detail && <span className="text-muted-foreground">{detail}</span>}
    </Button>
  );
}

/**
 * Lies over the model picker instead of opening a second popover, because pressing inside one
 * would dismiss the picker. Render it as a direct child of the picker's popover.
 */
export const PresetDefaultMenu = observer(function PresetDefaultMenu({
  preset,
  defaults,
  anchor,
  onUse,
  onClose,
}: {
  preset: ModelPreset;
  defaults: ModelPresetSettingsStore;
  anchor: HTMLElement;
  /** The choice made this preset the default, so the chat should run on it too. */
  onUse(): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [custom, setCustom] = useState<string>();
  const [error, setError] = useState<string>();
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const choosingTime = custom !== undefined;

  useLayoutEffect(() => {
    const menu = ref.current;
    const host = menu?.parentElement;
    if (!menu || !host) return;
    const origin = host.getBoundingClientRect();
    const { left, top } = calculatePopoverPosition(
      anchor.getBoundingClientRect(),
      { width: menu.offsetWidth, height: menu.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      "top",
      "end",
      4,
    );
    setPosition({
      left: left - origin.left - host.clientLeft,
      top: top - origin.top - host.clientTop,
    });
  }, [anchor, choosingTime, error]);

  const placed = position !== undefined;
  useEffect(() => {
    if (placed && !choosingTime)
      ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [placed, choosingTime]);

  useEffect(() => {
    const pointerDown = (event: PointerEvent) => {
      const { target } = event;
      if (target instanceof Node && !ref.current?.contains(target) && !anchor.contains(target))
        onCloseRef.current();
    };
    // The list scrolls under the menu, which would leave it beside the wrong preset.
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) onCloseRef.current();
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [anchor]);

  const status = defaults.defaultStatus(preset.id);
  const current = status?.kind === "current";
  const temporary = status !== undefined && status.kind !== "go-to";
  const currentUntil = status?.kind === "current" ? status.until : undefined;

  const useUntil = (until?: Date) => {
    void defaults.useAsDefault(preset.id, until?.toISOString());
    if (current) onClose();
    else onUse();
  };
  const useAlways = () => {
    void defaults.setDefaultPreset(preset.id);
    if (current) onClose();
    else onUse();
  };
  const dismiss = () => {
    onClose();
    anchor.focus({ preventScroll: true });
  };

  const fiveHours = new Date((currentUntil ? Date.parse(currentUntil) : Date.now()) + FIVE_HOURS);
  const tomorrow = tomorrowMorning();

  return (
    <div
      ref={ref}
      role={choosingTime ? "dialog" : "menu"}
      aria-label={`Default for new sessions: ${preset.name}`}
      data-slot="preset-default-menu"
      className={cn(
        "absolute z-10 rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl",
        choosingTime ? "p-3" : "w-56",
      )}
      // Placed before the first paint. Hiding it until then would block focusing its items,
      // because their transitions also delay becoming visible.
      style={position ?? { left: 0, top: 0 }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          // Escape closes this menu, not the whole picker.
          event.stopPropagation();
          if (choosingTime) setCustom(undefined);
          else dismiss();
          return;
        }
        if (choosingTime) return;
        if (event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
          return;
        }
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
        const index = items.findIndex((item) => item === document.activeElement);
        const next =
          event.key === "ArrowDown"
            ? (index + 1) % items.length
            : event.key === "ArrowUp"
              ? (index - 1 + items.length) % items.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        items[next]?.focus();
      }}
    >
      {choosingTime ? (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const date = new Date(custom);
            if (!(date.getTime() > Date.now())) setError("Choose a future date and time.");
            else useUntil(date);
          }}
        >
          <DateTimePicker
            value={custom}
            timeZone={snoozeTimeZone()}
            invalid={Boolean(error)}
            onChange={(value) => {
              setCustom(value);
              setError(undefined);
            }}
          />
          {error && (
            <Callout className="mt-3 max-w-72" variant="error" role="alert">
              {error}
            </Callout>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="outline" size="sm" type="button" onClick={() => setCustom(undefined)}>
              Cancel
            </Button>
            <Button size="sm" type="submit">
              Use as default
            </Button>
          </div>
        </form>
      ) : (
        <>
          <MenuItem detail={clockTime(fiveHours)} onClick={() => useUntil(fiveHours)}>
            {currentUntil ? "5 more hours" : "For 5 hours"}
          </MenuItem>
          <MenuItem detail={weekdayClockTime(tomorrow)} onClick={() => useUntil(tomorrow)}>
            Until tomorrow
          </MenuItem>
          <MenuItem
            onClick={() => setCustom(localSnoozeDateTime(currentUntil ?? fiveHours.toISOString()))}
          >
            Until a time…
          </MenuItem>
          {!(current && !currentUntil) && status?.kind !== "go-to" && (
            <MenuItem onClick={() => useUntil()}>Until I switch back</MenuItem>
          )}
          <div role="separator" className="mx-1 my-1 h-px bg-border" />
          <MenuItem onClick={useAlways}>
            {status?.kind === "go-to" ? "Switch back now" : "Make it my go-to"}
          </MenuItem>
          {temporary && (
            <MenuItem
              onClick={() => {
                void defaults.removeTemporaryDefault(preset.id);
                dismiss();
              }}
            >
              Remove
            </MenuItem>
          )}
        </>
      )}
    </div>
  );
});
