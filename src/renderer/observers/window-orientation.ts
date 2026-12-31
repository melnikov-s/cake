import { isPhoneLayout, isTouchLayout } from "../lib/phone-layout";
import { isTextField } from "../lib/text-field";
import type { RootStore } from "../stores/RootStore";

/** A phone has one orientation here: its Workspace covers the chat whichever way it is held. */
const currentOrientation = () =>
  isPhoneLayout() || window.matchMedia("(orientation: portrait)").matches
    ? "vertical"
    : "horizontal";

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
    navigator.setOrientation(currentOrientation());
  };
  navigator.setOrientation(currentOrientation());
  window.addEventListener("resize", resized);
  return () => window.removeEventListener("resize", resized);
}
