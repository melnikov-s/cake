import { effect } from "r-state-tree";
import { isPhoneLayout, isTabLayout, isTouchLayout } from "../lib/phone-layout";
import { isTextField } from "../lib/text-field";
import type { RootStore } from "../stores/RootStore";

/** A phone has one orientation here: its Workspace covers the chat whichever way it is held. */
const currentLayout = () => ({
  orientation:
    isPhoneLayout() || window.matchMedia("(orientation: portrait)").matches
      ? ("vertical" as const)
      : ("horizontal" as const),
  touch: isTouchLayout(),
  tabs: isTabLayout(),
});

/** Follows the window's size. The Workspace changes before the browser paints the new size. */
export function observeWindowOrientation(root: RootStore) {
  const navigator = root.workspaceNavigatorStore;
  let size = { width: window.innerWidth, height: window.innerHeight };
  const resized = () => {
    const next = { width: window.innerWidth, height: window.innerHeight };
    // Where a browser follows `interactive-widget` in browser/index.html, its on-screen keyboard
    // makes the page itself lower. Turning the device also changes the width.
    const keyboardOpened =
      isTouchLayout() &&
      next.width === size.width &&
      next.height < size.height &&
      isTextField(document.activeElement);
    if (keyboardOpened) return;
    size = next;
    navigator.setLayout(currentLayout());
  };
  navigator.setLayout(currentLayout());
  // Cake starts with the Chat tab. The page's address can name another one.
  navigator.closeTab();
  const stopMarking = effect(() => {
    document.documentElement.toggleAttribute("data-workspace-tabs", navigator.tabs);
  });
  window.addEventListener("resize", resized);
  return () => {
    window.removeEventListener("resize", resized);
    stopMarking();
    document.documentElement.removeAttribute("data-workspace-tabs");
  };
}
