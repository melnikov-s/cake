import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { observer } from "r-state-tree/react";
import { formatHotkey, hotkeyFromKeyboardEvent } from "../lib/hotkeys";
import { nextFrame } from "../lib/next-frame";
import { isTouchLayout } from "../lib/phone-layout";
import { showsShortcuts } from "../lib/shortcut-hints";
import { cn } from "../lib/utils";
import type { HelperPlace } from "../settings-helper/places";
import type { SettingsHelperStore } from "../stores/SettingsHelperStore";
import { UndoChange } from "./settings/settings-change-mark";
import {
  SettingsHelperCharacter,
  type CharacterHandle,
  type Spot,
} from "./settings-helper-character";
import { IconButton } from "./ui/icon-button";
import { SendIcon, StopIcon } from "./ui/icons";
import { Textarea } from "./ui/textarea";
import { ThinkingDots } from "./ui/thinking-bubble";

const shortcut = "Mod+Shift+J";
const margin = 8;
const gap = 10;
/** A page that still loads its settings gets this long before he gives up on a control. */
const FIND_LIMIT_MS = 1_500;
const scroller = (layer: HTMLElement | null) =>
  layer?.querySelector<HTMLElement>("#settings-content-scroll") ?? undefined;
const coverOf = (content: HTMLElement) =>
  Number.parseFloat(content.style.getPropertyValue("--settings-helper-cover")) || 0;

async function findControl(layer: HTMLElement | null, targetId: string) {
  const until = performance.now() + FIND_LIMIT_MS;
  // The page that he asked for is drawn first.
  await nextFrame();
  for (;;) {
    const target = document.getElementById(targetId);
    if (target && layer?.contains(target)) return target;
    if (performance.now() > until) return undefined;
    await nextFrame();
  }
}

/** Into the middle of what the conversation leaves free. A tall control starts at its label. */
function center(content: HTMLElement, target: HTMLElement) {
  const box = target.getBoundingClientRect();
  const frame = content.getBoundingClientRect();
  const cover = coverOf(content);
  const room = Math.max(72, (frame.height - cover - box.height) / 2);
  content.scrollBy?.({ top: box.top - frame.top - cover - room, behavior: "instant" });
}

/** On the top edge of the control, clear of its label. */
function perchOn(target: HTMLElement, fallback: Spot): Spot {
  return () => {
    if (!target.isConnected) return fallback();
    const box = target.getBoundingClientRect();
    return { x: box.left + box.width * 0.55, y: box.top - 5 };
  };
}

/** The little guy at the bottom of the section list, and his conversation. */
export const SettingsHelper = observer(function SettingsHelper({
  helper,
  layer,
}: {
  helper: SettingsHelperStore;
  layer: RefObject<HTMLElement | null>;
}) {
  const guy = useRef<CharacterHandle>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [travelling, setTravelling] = useState(false);
  const { open, away, thinking } = helper;
  const shown = open && !away && !travelling;

  const home: Spot = () => {
    // The section list and the compact header each have a place; one of them is visible.
    const places = layer.current?.querySelectorAll<HTMLElement>("[data-helper-home]") ?? [];
    const box = Array.from(places)
      .find((element) => element.getClientRects().length > 0)
      ?.getBoundingClientRect();
    return { x: box ? box.left + box.width / 2 : 0, y: box?.bottom ?? 0 };
  };

  useEffect(
    () =>
      helper.attach({
        async goTo({ targetId }: HelperPlace) {
          const target = await findControl(layer.current, targetId);
          const content = scroller(layer.current);
          if (!target || !content) return false;
          center(content, target);
          await guy.current?.goTo(perchOn(target, home));
          guy.current?.lookAt(target);
          return true;
        },
      }),
    [helper, layer],
  );

  // He talks from his own place, so he is back there before the answer shows.
  const wasAway = useRef(false);
  useEffect(() => {
    if (away) {
      wasAway.current = true;
      return;
    }
    if (!wasAway.current) return;
    wasAway.current = false;
    let current = true;
    setTravelling(true);
    void guy.current?.goHome().then(() => {
      if (current) setTravelling(false);
    });
    return () => {
      current = false;
      setTravelling(false);
    };
  }, [away]);

  const openConversation = () => {
    guy.current?.stay();
    helper.setOpen(true);
    if (!isTouchLayout())
      requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
  };
  const closeConversation = (returnFocus: boolean) => {
    helper.setOpen(false);
    if (returnFocus) guy.current?.focus();
    if (!helper.away) void guy.current?.goHome();
  };
  const latest = useRef({ openConversation, closeConversation });
  latest.current = { openConversation, closeConversation };
  useEffect(() => {
    const press = (event: PointerEvent) => {
      if (
        helper.open &&
        !helper.away &&
        event.target instanceof Element &&
        !event.target.closest("[data-settings-helper], [data-settings-helper-bubble], [data-undo]")
      )
        latest.current.closeConversation(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && helper.open && !event.isComposing) {
        // Settings itself stays open.
        event.preventDefault();
        latest.current.closeConversation(true);
      } else if (hotkeyFromKeyboardEvent(event) === shortcut) {
        event.preventDefault();
        latest.current.openConversation();
      }
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", key);
    };
  }, [helper]);

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      <SettingsHelperCharacter
        ref={guy}
        layer={layer}
        home={home}
        expanded={shown}
        thinking={thinking && !shown}
        shortcut={showsShortcuts() ? formatHotkey(shortcut) : undefined}
        onClick={() => (helper.open ? closeConversation(false) : openConversation())}
      />
      {open && (
        <SettingsHelperBubble helper={helper} layer={layer} guy={guy} field={field} shown={shown} />
      )}
    </div>
  );
});

const tailClassName = cn(
  "absolute size-3 rotate-45 border-border bg-popover",
  "group-data-[side=above]/bubble:-bottom-[7px] group-data-[side=above]/bubble:border-r group-data-[side=above]/bubble:border-b",
  "group-data-[side=below]/bubble:-top-[7px] group-data-[side=below]/bubble:border-t group-data-[side=below]/bubble:border-l",
);

/** Points at him wherever he is. While he is away it is only hidden, so writing goes on after. */
const SettingsHelperBubble = observer(function SettingsHelperBubble({
  helper,
  layer,
  guy,
  field,
  shown,
}: {
  helper: SettingsHelperStore;
  layer: RefObject<HTMLElement | null>;
  guy: RefObject<CharacterHandle | null>;
  field: RefObject<HTMLTextAreaElement | null>;
  shown: boolean;
}) {
  const bubble = useRef<HTMLDivElement>(null);
  const tail = useRef<HTMLSpanElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const { turns, thinking, draft } = helper;

  useLayoutEffect(() => {
    let frame = 0;
    const content = scroller(layer.current);
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const area = layer.current?.getBoundingClientRect();
      const him = guy.current?.box();
      if (!area || !him || !bubble.current || !tail.current || !content) return;
      const { offsetWidth: width, offsetHeight: height } = bubble.current;
      const middle = him.left + him.width / 2 - area.left;
      const left = Math.max(margin, Math.min(area.width - width - margin, middle - width / 2));
      const above = him.top - area.top - height - gap;
      const side = above < margin ? "below" : "above";
      const top = side === "above" ? above : him.bottom - area.top + gap;
      const fitting = Math.max(margin, Math.min(top, area.height - height - margin));
      bubble.current.style.left = `${left}px`;
      bubble.current.style.top = `${fitting}px`;
      bubble.current.dataset.side = side;
      tail.current.style.left = `${Math.max(12, Math.min(width - 24, middle - left - 6))}px`;
      // Below him it lies over the page, which then starts under it.
      const list = layer.current?.querySelector("aside");
      const compact = !list?.getClientRects().length;
      const cover = compact
        ? Math.max(0, area.top + fitting + height + gap - content.getBoundingClientRect().top)
        : 0;
      if (Math.abs(cover - coverOf(content)) >= 1)
        content.style.setProperty("--settings-helper-cover", `${cover}px`);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      content?.style.removeProperty("--settings-helper-cover");
    };
  }, [guy, layer]);

  // The newest words stay in view, and so does what he changed for them: a prompt is taller once
  // it shows both texts, and the conversation can lie over the control.
  const lastTurn = turns.at(-1)?.id;
  useLayoutEffect(() => {
    if (conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight;
  }, [lastTurn, thinking]);
  const changedTarget = helper.latestChanges.at(-1)?.settings[0]?.place?.targetId;
  useEffect(() => {
    if (!shown || !changedTarget) return;
    const timer = setTimeout(() => {
      const content = scroller(layer.current);
      const target = document.getElementById(changedTarget);
      if (!content || !target) return;
      const frame = content.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      if (box.top < frame.top + coverOf(content) || box.bottom > frame.bottom)
        center(content, target);
    }, 60);
    return () => clearTimeout(timer);
  }, [shown, changedTarget, lastTurn, layer]);

  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.style.height = "auto";
    if (input.scrollHeight) input.style.height = `${input.scrollHeight + 2}px`;
  }, [draft, field]);

  return (
    <div
      ref={bubble}
      data-settings-helper-bubble
      role="dialog"
      aria-label="Ask about settings"
      className={cn(
        "group/bubble absolute grid w-59 animate-dialog-enter gap-2 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg transition-opacity max-[620px]:w-[min(24rem,calc(100%-1rem))] phone:w-[min(24rem,calc(100%-1rem))]",
        shown ? "pointer-events-auto" : "pointer-events-none opacity-0",
      )}
    >
      <span ref={tail} aria-hidden="true" className={tailClassName} />
      {(turns.length > 0 || thinking) && (
        <div
          ref={conversation}
          role="log"
          aria-label="Conversation"
          tabIndex={0}
          className="grid max-h-56 gap-2 overflow-y-auto overscroll-contain rounded-md px-1 text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-[620px]:max-h-32 phone:max-h-32 phone:text-sm"
        >
          {turns.map(({ id, role, text }) => (
            <p
              key={id}
              data-turn={role}
              className={cn(
                "whitespace-pre-wrap [overflow-wrap:anywhere]",
                role === "user" &&
                  "ml-6 justify-self-end rounded-lg border border-hairline bg-user-message px-2 py-1 text-user-message-foreground",
              )}
            >
              {text}
            </p>
          ))}
          {helper.changesElsewhere.map((change) => (
            <div key={change.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-muted-foreground">
                {change.settings[0]?.label}
              </span>
              <UndoChange change={change} />
            </div>
          ))}
          {thinking && (
            <span role="status" aria-label="Thinking" className="flex h-5 items-center gap-1">
              <ThinkingDots />
            </span>
          )}
        </div>
      )}
      <form
        className="relative"
        onSubmit={(event) => {
          event.preventDefault();
          void helper.ask();
        }}
      >
        <Textarea
          ref={field}
          rows={1}
          size="sm"
          aria-label="Ask about settings"
          placeholder={turns.length ? "Reply…" : "What should I change?"}
          enterKeyHint="send"
          className="max-h-24 resize-none pr-9 phone:pr-12 touch:text-base"
          value={draft}
          onChange={(event) => {
            helper.setDraft(event.target.value);
            guy.current?.lookAt(field.current);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void helper.ask();
          }}
        />
        {thinking ? (
          <IconButton
            ariaLabel="Stop"
            className="absolute right-1 bottom-1 size-7 phone:right-0 phone:bottom-0 phone:size-11"
            onClick={() => helper.stop()}
          >
            <StopIcon />
          </IconButton>
        ) : (
          <IconButton
            ariaLabel="Send"
            type="submit"
            disabled={!draft.trim()}
            className="absolute right-1 bottom-1 size-7 disabled:opacity-40 phone:right-0 phone:bottom-0 phone:size-11"
          >
            <SendIcon />
          </IconButton>
        )}
      </form>
    </div>
  );
});
