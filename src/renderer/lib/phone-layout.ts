import { useSyncExternalStore } from "react";

// Keep in sync with the `phone:` Tailwind variant in styles.css. Size alone decides, so a
// browser's responsive mode without touch gets the phone layout too.
const phoneLayoutQuery = "(max-width: 620px), (max-width: 1000px) and (max-height: 500px)";

/** The browser app at phone size. A narrow window of the desktop app is not a phone. */
export function isPhoneLayout() {
  return (
    document.documentElement.dataset.host === "browser" &&
    window.matchMedia(phoneLayoutQuery).matches
  );
}

const subscribeTo = (media: string) => (listener: () => void) => {
  const query = window.matchMedia(media);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
const subscribePhone = subscribeTo(phoneLayoutQuery);

/** Presentation only: resizing never changes saved desktop/workspace state. */
export function usePhoneLayout() {
  return useSyncExternalStore(subscribePhone, isPhoneLayout, () => false);
}

// Keep in sync with the `touch:` Tailwind variant in styles.css. The size and the browser's name
// say nothing here: an iPad is as wide as a laptop and calls itself a Mac. With a trackpad
// attached it can hover, but `any-pointer` still reports the touch screen.
const touchLayoutQuery = `(hover: none), (any-pointer: coarse), ${phoneLayoutQuery}`;

/** The browser app on a phone or any other touch screen, where hover can't reveal anything. */
export function isTouchLayout() {
  return (
    document.documentElement.dataset.host === "browser" &&
    window.matchMedia(touchLayoutQuery).matches
  );
}

/** The browser app on a device that can be touched, at any size. */
export function hasTouchScreen() {
  return (
    document.documentElement.dataset.host === "browser" &&
    window.matchMedia("(any-pointer: coarse)").matches
  );
}

const subscribeTouch = subscribeTo(touchLayoutQuery);

export function useTouchLayout() {
  return useSyncExternalStore(subscribeTouch, isTouchLayout, () => false);
}

/**
 * A phone or tablet held upright shows one surface at a time, chosen with tabs in its top bar.
 * Ask `WorkspaceNavigatorStore.tabs` instead: this answer changes when a keyboard makes the page low.
 */
export function isTabLayout() {
  return isTouchLayout() && window.matchMedia("(orientation: portrait)").matches;
}

// Keep in sync with the `narrow:` Tailwind variant in styles.css.
const workspaceOverlayQuery = "(width < 700px)";

/** Whether the Workspace accessory currently covers the conversation instead of sitting beside it. */
export function workspaceAccessoryOverlays() {
  return isPhoneLayout() || window.matchMedia(workspaceOverlayQuery).matches;
}
