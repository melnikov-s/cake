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

function subscribe(listener: () => void) {
  const query = window.matchMedia(phoneLayoutQuery);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** Presentation only: resizing never changes saved desktop/workspace state. */
export function usePhoneLayout() {
  return useSyncExternalStore(subscribe, isPhoneLayout, () => false);
}

// Keep in sync with the `narrow:` Tailwind variant in styles.css.
const workspaceOverlayQuery = "(width < 700px)";

/** Whether the Workspace accessory currently covers the conversation instead of sitting beside it. */
export function workspaceAccessoryOverlays() {
  return isPhoneLayout() || window.matchMedia(workspaceOverlayQuery).matches;
}
