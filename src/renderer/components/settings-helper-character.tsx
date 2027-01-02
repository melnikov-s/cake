import { useEffect, useImperativeHandle, useRef, type Ref, type RefObject } from "react";
import { avatarRestEvent, type AvatarLeap, type AvatarShift } from "../lib/drag-session-avatar";
import { nextFrame } from "../lib/next-frame";
import { sessionLabelPalette } from "../../utils/session-label-palette";
import { Avatar } from "./ui/avatar";
import { ThinkingBubble } from "./ui/thinking-bubble";
import { TooltipBubble, useTooltip } from "./ui/tooltip";

const seed = "little-guy-53";
const colors = ["blue"] as const;
/** Safari has no typed attr(), which the avatar uses for this color. */
const ink = { color: sessionLabelPalette[colors[0]] };
const size = 40;
/** Empty space under his drawing at this size. */
const feet = 5;
/** A leap that has not landed by then never will, for example in a window that is not drawn. */
const LEAP_LIMIT_MS = 2_500;
const ARRIVE_LIMIT_MS = 1_500;

/** The middle of his feet, in the window. Read again whenever the page moves. */
export type Spot = () => { readonly x: number; readonly y: number };

export interface CharacterHandle {
  /** Resolves when he touches the ground there, or stands there without a jump. */
  goTo(spot: Spot): Promise<void>;
  /** Resolves when he is beside his own place, not at the first bounce on the way. */
  goHome(): Promise<void>;
  /** Stays on the floor under him, if he was thrown and is still on his way back. */
  stay(): void;
  lookAt(element: Element | null): void;
  focus(): void;
  hasFocus(): boolean;
  /** Where his drawing is right now, also while he flies. */
  box(): DOMRect | undefined;
}

/** Stands on a perch in `layer`. The avatar's own code animates, drags, throws and bounces him. */
export function SettingsHelperCharacter({
  ref,
  layer,
  home,
  expanded,
  thinking,
  shortcut,
  onClick,
}: {
  ref: Ref<CharacterHandle>;
  layer: RefObject<HTMLElement | null>;
  home: Spot;
  expanded: boolean;
  thinking: boolean;
  /** Nothing while shortcuts are not shown. */
  shortcut: string | undefined;
  onClick(): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const latestHome = useRef(home);
  latestHome.current = home;
  const atHome = useRef<Spot>(() => latestHome.current()).current;
  const spot = useRef<Spot>(atHome);
  const tooltip = useTooltip();
  const host = () => button.current?.querySelector<HTMLElement>("[data-slot=avatar]");
  const place = () => {
    const frame = layer.current?.getBoundingClientRect();
    if (!frame || !button.current) return;
    const { x, y } = spot.current();
    const left = Math.max(4, Math.min(frame.width - size - 4, x - frame.left - size / 2));
    button.current.style.left = `${left}px`;
    button.current.style.top = `${y - frame.top - size + feet}px`;
  };
  useEffect(() => {
    place();
    const frame = layer.current;
    if (!frame) return;
    const observer = new ResizeObserver(place);
    observer.observe(frame);
    frame.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      frame.removeEventListener("scroll", place, true);
    };
  }, [layer]);

  const stand = (target: Spot) => {
    host()?.dispatchEvent(new Event(avatarRestEvent));
    spot.current = target;
    place();
  };
  /** Moves his perch sideways without moving him. */
  const shiftTo = (target: Spot) => {
    const before = button.current?.getBoundingClientRect().left ?? 0;
    spot.current = target;
    place();
    const detail: AvatarShift = {
      dx: (button.current?.getBoundingClientRect().left ?? 0) - before,
    };
    host()?.dispatchEvent(new CustomEvent("avatar-shift", { detail }));
  };
  const goTo = (target: Spot) => {
    const from = button.current?.getBoundingClientRect();
    const guy = host();
    const still = document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!from?.width || !guy || still) {
      stand(target);
      return Promise.resolve();
    }
    const to = target();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        stand(target);
        resolve();
      }, LEAP_LIMIT_MS);
      const detail: AvatarLeap = {
        dx: to.x - size / 2 - from.left,
        dy: to.y - size + feet - from.top,
        onPerch: () => {
          spot.current = target;
          place();
        },
        onLand: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      guy.dispatchEvent(new CustomEvent("avatar-leap", { detail }));
    });
  };
  useImperativeHandle(ref, () => ({
    goTo,
    async goHome() {
      const from = button.current?.getBoundingClientRect();
      if (!from || (spot.current === atHome && !host()?.dataset.physics)) return;
      // From the height of his own floor he just walks back.
      if (Math.abs(atHome().y - size + feet - from.top) < 2) shiftTo(atHome);
      else await goTo(atHome);
      const until = performance.now() + ARRIVE_LIMIT_MS;
      const distance = () => {
        const box = host()?.getBoundingClientRect();
        return box ? Math.abs(box.left + box.width / 2 - atHome().x) : 0;
      };
      while (distance() > size && performance.now() < until) await nextFrame();
    },
    stay() {
      const frame = layer.current?.getBoundingClientRect();
      const now = host()?.getBoundingClientRect();
      if (!frame || !now || !host()?.dataset.physics) return;
      const x = now.left + now.width / 2 - frame.left;
      const floor = spot.current;
      shiftTo(() => ({
        x: (layer.current?.getBoundingClientRect().left ?? 0) + x,
        y: floor().y,
      }));
    },
    lookAt(element) {
      if (!element) return;
      const { left, top, width, height } = element.getBoundingClientRect();
      // His eyes follow the pointer.
      const at = { clientX: left + width / 2, clientY: top + height / 2, pointerType: "mouse" };
      window.dispatchEvent(new PointerEvent("pointermove", at));
    },
    focus: () => button.current?.focus({ preventScroll: true }),
    hasFocus: () => document.activeElement === button.current,
    box: () => host()?.getBoundingClientRect(),
  }));
  return (
    <button
      ref={button}
      type="button"
      data-settings-helper
      aria-label="Ask about settings"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-keyshortcuts={shortcut && "Meta+Shift+J"}
      className="pointer-events-auto absolute size-10 cursor-grab touch-none rounded-md outline-offset-2 select-none data-avatar-held:cursor-grabbing"
      onMouseEnter={(event) => tooltip.show(event.currentTarget)}
      onMouseLeave={tooltip.hide}
      onPointerDown={tooltip.hide}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) tooltip.show(event.currentTarget);
      }}
      onBlur={tooltip.hide}
      onClick={onClick}
    >
      <Avatar
        kind="session"
        seed={seed}
        labelColors={colors}
        style={ink}
        animated
        className="size-10"
      />
      {thinking && <ThinkingBubble className="absolute bottom-[85%] left-[70%] animate-fade-in" />}
      {tooltip.anchor && !expanded && !thinking && (
        <TooltipBubble
          label={["Ask about settings", shortcut].filter(Boolean).join(" ")}
          anchor={tooltip.anchor}
          placement="above"
        />
      )}
    </button>
  );
}
