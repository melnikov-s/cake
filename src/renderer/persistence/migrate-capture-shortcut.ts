import type { StoreSnapshot } from "r-state-tree";
import { DEFAULT_CAPTURE_SHORTCUT } from "../../contracts/desktop/screen-capture-data";

/**
 * The former default was saved even if nobody chose it, and macOS now uses it for Siri.
 * Only state without a `shortcutVersion` moves, so choosing Mod+Shift+6 again is kept.
 */
export function migrateCaptureShortcut(snapshot: StoreSnapshot): StoreSnapshot {
  const capture = snapshot.children?.screenCaptureStore;
  if (
    !capture ||
    Array.isArray(capture) ||
    capture.state?.shortcut !== "Mod+Shift+6" ||
    capture.state.shortcutVersion !== undefined
  )
    return snapshot;
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      screenCaptureStore: {
        ...capture,
        state: { ...capture.state, shortcut: DEFAULT_CAPTURE_SHORTCUT },
      },
    },
  };
}
