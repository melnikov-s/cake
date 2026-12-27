import { createContext, useContext, useEffect, type RefObject } from "react";
import { observer } from "r-state-tree/react";
import { messageEntryIds, type TranscriptItem } from "../../utils/chat-transcript-items";
import type { ProjectChatScrollNavigatorStore } from "../stores/ProjectChatScrollNavigatorStore";

/** Keeps which messages the reader has seen. Undefined where rows are covered or not tracked. */
export const SeenMessagesContext = createContext<ProjectChatScrollNavigatorStore | undefined>(
  undefined,
);

/** A desktop window reports "visible" even when hidden or minimized, because its background
 * throttling is off. There only focus proves that somebody can see it. */
const windowIsSeen = () =>
  document.visibilityState === "visible" && (!window.cake || document.hasFocus());

/** How much of a row must be inside the viewport, which leaves out the space below its text. */
const EDGE = 24;

/** Reports a row's unseen messages once the row is on screen in a visible window. */
export const SeenMessages = observer(function SeenMessages({
  item,
  row,
}: {
  item: TranscriptItem;
  row: RefObject<HTMLElement | null>;
}) {
  const navigator = useContext(SeenMessagesContext);
  const unseen = navigator
    ? messageEntryIds(item)
        .filter((id) => navigator.unseenIds.has(id))
        .join("\n")
    : "";
  useEffect(() => {
    const element = row.current;
    if (!navigator || !unseen || !element || !("IntersectionObserver" in globalThis)) return;
    let onScreen = false;
    const check = () => {
      if (onScreen && windowIsSeen()) navigator.see(unseen.split("\n"));
    };
    const root = element.closest<HTMLElement>(".transcript");
    // The composer floats over the end of the transcript.
    const composer = root
      ? parseFloat(getComputedStyle(root).getPropertyValue("--composer-dock-height")) || 0
      : 0;
    const intersection = new IntersectionObserver(
      (entries) => {
        onScreen = Boolean(entries.at(-1)?.isIntersecting);
        check();
      },
      { root, rootMargin: `-${EDGE}px 0px -${composer + EDGE}px` },
    );
    intersection.observe(element);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      intersection.disconnect();
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [navigator, row, unseen]);
  return null;
});
