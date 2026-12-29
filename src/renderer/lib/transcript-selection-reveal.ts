import type { LegendListRef } from "@legendapp/list/react";

/**
 * Shows a selected message from its start. With `toTop` it moves to the top of the reading
 * area even when it is already visible, so that the answer below it can be read. Otherwise
 * only a message whose start is above the reading area is aligned to that start, even when
 * the rest of it already covers the viewport: Legend List's `scrollIndexIntoView` leaves
 * such a message where it is, so a link to a long newest answer showed only its end.
 */
export function revealTranscriptSelection(
  list: LegendListRef,
  {
    index,
    key,
    start,
    end,
    toTop,
  }: { index: number; key: string; start: number; end: number; toTop: boolean },
) {
  // The anchor offset is how far the viewport top lies past the item's start.
  const anchor = list.anchorVisibleContent({ key, hold: false });
  if (toTop || (anchor && -anchor.offset < start))
    // Legend List aligns the last item's end unless a view position is given.
    return list.scrollToIndex({ index, animated: false, viewOffset: start, viewPosition: 0 });
  return list.scrollIndexIntoView({ index, animated: false, viewportMargin: { start, end } });
}

/** The list knows only the row of background work. The selected message can be far down in it. */
export function revealInBackgroundWork(scroller: HTMLElement, start: number, end: number) {
  const message = scroller.querySelector(
    '[data-slot="background-work"] [data-slot="transcript-item"][aria-current="true"]',
  );
  if (!message) return;
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = message.getBoundingClientRect();
  if (top < view.top + start || bottom > view.bottom - end)
    scroller.scrollTop += top - view.top - start;
}
