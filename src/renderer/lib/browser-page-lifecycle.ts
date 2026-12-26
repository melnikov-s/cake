import { safeViewport } from "./safe-viewport";

/** Browser-only viewport and transport lifecycle. Never reload or replay a command. */
export function observeBrowserPageLifecycle(
  element: HTMLElement,
  callbacks: { persist(): void; reconnect(): void; dispose(): void },
) {
  const viewport = window.visualViewport;
  const installed = window.matchMedia("(display-mode: standalone)");
  const resize = () => {
    // dvh alone does not follow the iOS keyboard. Keep the whole shell (including
    // the connection banner) inside the visual viewport without disabling zoom.
    // Pinch zoom also shrinks and moves the visual viewport; it must not lay the app out again.
    const scale = viewport?.scale ?? 1;
    const height = (viewport?.height ?? window.innerHeight) * scale;
    const covered = window.innerHeight - height;
    if (installed.matches && covered <= safeViewport().inset.bottom + 1) {
      // iOS can leave the home indicator's area out of the visual viewport. Nothing covers the
      // page, so it fills the window, whatever height iOS reports.
      Object.assign(element.style, { top: "0px", bottom: "0px", height: "auto" });
      element.removeAttribute("data-keyboard-open");
      return;
    }
    element.style.bottom = "";
    element.style.height = `${height}px`;
    if (scale <= 1.01) element.style.top = `${viewport?.offsetTop ?? 0}px`;
    // The home indicator's inset is behind the keyboard, not above it. Without browser bars, only
    // a keyboard or its toolbar covers the page.
    element.toggleAttribute("data-keyboard-open", installed.matches || covered > 120);
  };
  const resume = () => {
    if (document.visibilityState === "visible") callbacks.reconnect();
  };
  const visibilityChange = () => {
    // iOS can discard a page in the background without another event.
    if (document.visibilityState === "hidden") callbacks.persist();
    else resume();
  };
  const pageShow = (event: PageTransitionEvent) => {
    resize();
    if (event.persisted) callbacks.reconnect();
  };
  const pageHide = (event: PageTransitionEvent) => {
    callbacks.persist();
    // A bfcache restore resumes this same document and its Stores.
    if (!event.persisted) callbacks.dispose();
  };
  resize();
  viewport?.addEventListener("resize", resize);
  viewport?.addEventListener("scroll", resize);
  window.addEventListener("resize", resize);
  window.addEventListener("online", resume);
  window.addEventListener("offline", callbacks.reconnect);
  window.addEventListener("pageshow", pageShow);
  window.addEventListener("pagehide", pageHide);
  document.addEventListener("visibilitychange", visibilityChange);
  return () => {
    viewport?.removeEventListener("resize", resize);
    viewport?.removeEventListener("scroll", resize);
    window.removeEventListener("resize", resize);
    window.removeEventListener("online", resume);
    window.removeEventListener("offline", callbacks.reconnect);
    window.removeEventListener("pageshow", pageShow);
    window.removeEventListener("pagehide", pageHide);
    document.removeEventListener("visibilitychange", visibilityChange);
  };
}
