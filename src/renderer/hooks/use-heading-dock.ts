import type { LegendListRef } from "@legendapp/list/react";
import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { TranscriptPresentationRow } from "../lib/transcript-presentation-rows";

/**
 * How far below the project name a heading docks. Collapsed headings are 13px further apart than
 * the name is tall: the next one must not cover a heading that rests exactly at the top.
 */
const dockGap = 12;
/** With no heading in the row to cover, one docks as it meets the header's lower edge. */
const emptyRowDockGap = 21;

/**
 * Moves the next heading into the header row before it reaches the project name there, and tells
 * the header when a heading holds its row. The list pins a heading only once it is at the very top.
 *
 * Returns the update to run as the list scrolls. It writes to the heading and the chat directly,
 * so scrolling renders nothing. See `.transcript-heading` for the movement.
 */
export function useHeadingDock(
  listRef: RefObject<LegendListRef | null>,
  scroller: HTMLElement | null,
  rows: readonly TranscriptPresentationRow<unknown>[],
  stickyIndices: readonly number[],
  enabled: boolean,
) {
  const layout = useRef({ rows, stickyIndices });
  layout.current = { rows, stickyIndices };
  const docked = useRef<{ heading: HTMLElement; gap: number }>(undefined);
  const update = useCallback(() => {
    const list = listRef.current;
    const chat = scroller?.closest<HTMLElement>('[data-slot="chat"]');
    if (!enabled || !list || !chat) return;
    const { rows, stickyIndices } = layout.current;
    const state = list.getState();
    const pinned = rows[state.activeStickyIndex]?.kind === "task-heading";
    const nextIndex = stickyIndices.find((index) => index > state.activeStickyIndex);
    const next = nextIndex === undefined ? undefined : rows[nextIndex];
    const position =
      next?.kind === "task-heading"
        ? list.anchorVisibleContent({ key: next.key, hold: false })
        : undefined;
    // Read from the header's own inline style, so that scrolling forces no layout.
    const nameHeight = Number(chat.style.getPropertyValue("--chat-identity-height"));
    const gap = pinned ? dockGap : emptyRowDockGap;
    const top = position ? -position.offset : Infinity;
    // SAFETY: the web list's containers are HTML elements.
    const container =
      top < nameHeight + gap ? (state.elementAtIndex(nextIndex!) as HTMLElement | null) : null;
    const heading = container?.querySelector<HTMLElement>(".transcript-heading") ?? undefined;
    const previous = docked.current;
    if (previous && previous.heading !== heading) {
      previous.heading.removeAttribute("data-docked");
      // It glides back to where it docked. The name's height changes with the phone layout.
      previous.heading.style.setProperty(
        "--heading-top",
        `calc(var(--chat-identity-height) + ${previous.gap})`,
      );
    }
    docked.current = heading && { heading, gap };
    if (heading) {
      heading.setAttribute("data-docked", "");
      heading.style.setProperty("--heading-top", `${Math.max(0, top)}`);
    }
    chat.toggleAttribute("data-heading-pinned", pinned || heading !== undefined);
  }, [enabled, listRef, scroller]);
  const rowCount = rows.length;
  useLayoutEffect(() => {
    const list = listRef.current;
    const chat = scroller?.closest('[data-slot="chat"]');
    if (!enabled || !list || !chat) return;
    update();
    const { listen } = list.getState();
    const stops = [
      listen("activeStickyIndex", update),
      // A heading also moves without scrolling, as when a section above it folds.
      listen("lastPositionUpdate", update),
    ];
    return () => {
      for (const stop of stops) stop();
      chat.removeAttribute("data-heading-pinned");
    };
  }, [enabled, listRef, rowCount, scroller, update]);
  return update;
}
