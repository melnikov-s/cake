import { useEffect, type RefObject } from "react";

/** Keeps a scrolling text at its last line while it grows, until the reader scrolls it up. */
export function useNewestLine(scroller: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let following = true;
    const follow = () => {
      if (following) element.scrollTop = element.scrollHeight;
    };
    const noteScroll = () => {
      following = element.scrollHeight - element.clientHeight - element.scrollTop < 2;
    };
    const mutations = new MutationObserver(follow);
    mutations.observe(element, { childList: true, subtree: true, characterData: true });
    const sizes = new ResizeObserver(follow);
    sizes.observe(element);
    element.addEventListener("scroll", noteScroll, { passive: true });
    follow();
    return () => {
      mutations.disconnect();
      sizes.disconnect();
      element.removeEventListener("scroll", noteScroll);
    };
  }, [scroller]);
}
