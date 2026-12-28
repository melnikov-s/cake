import { useEffect, type RefObject } from "react";

/**
 * Keeps the code snippet in `container` at its last line, until the reader scrolls it up. The
 * snippet gets its lines and its height some time after it is mounted, on a phone much later.
 */
export function useNewestLine(container: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let following = true;
    const body = () => element.querySelector("[data-streamdown=code-block-body]");
    const follow = () => {
      const code = body();
      if (code && following) code.scrollTop = code.scrollHeight;
    };
    const noteScroll = () => {
      const code = body();
      if (code) following = code.scrollHeight - code.clientHeight - code.scrollTop < 2;
    };
    const mutations = new MutationObserver(follow);
    mutations.observe(element, { childList: true, subtree: true, characterData: true });
    const sizes = new ResizeObserver(follow);
    sizes.observe(element);
    element.addEventListener("scroll", noteScroll, { capture: true, passive: true });
    follow();
    return () => {
      mutations.disconnect();
      sizes.disconnect();
      element.removeEventListener("scroll", noteScroll, { capture: true });
    };
  }, [container]);
}
