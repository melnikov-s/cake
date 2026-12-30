import type { StoreSnapshot } from "r-state-tree";
import {
  DEFAULT_CAPTURE_SHORTCUT,
  DEFAULT_TALK_AND_DRAW_SHORTCUT,
} from "../../contracts/desktop/screen-capture-data";

/**
 * The former default was saved even if nobody chose it, and macOS now uses it for Siri.
 * Only state without a `shortcutVersion` moves, so choosing Mod+Shift+6 again is kept.
 */
export function migrateCaptureShortcut(snapshot: StoreSnapshot): StoreSnapshot {
  const capture = snapshot.children?.screenCaptureStore;
  if (Array.isArray(capture)) return snapshot;
  const state = { ...capture?.state };
  if (state.shortcut === "Mod+Shift+6" && state.shortcutVersion === undefined)
    state.shortcut = DEFAULT_CAPTURE_SHORTCUT;

  // Never turn a previously customized shortcut into consent to record.
  const settings = snapshot.children?.settingsStore;
  const children = Array.isArray(settings) ? undefined : settings?.children;
  const overlay = children?.cakeChatOverlay;
  const hotkeys = children?.hotkeys;
  const bindings = Array.isArray(hotkeys) ? undefined : hotkeys?.state?.bindings;
  if (
    state.talkAndDrawShortcut === undefined &&
    (state.shortcut === DEFAULT_TALK_AND_DRAW_SHORTCUT ||
      (!Array.isArray(overlay) && overlay?.state?.shortcut === DEFAULT_TALK_AND_DRAW_SHORTCUT) ||
      Object.values(bindings ?? {}).includes(DEFAULT_TALK_AND_DRAW_SHORTCUT))
  )
    state.talkAndDrawShortcut = "";
  if (
    state.shortcut === capture?.state?.shortcut &&
    state.talkAndDrawShortcut === capture?.state?.talkAndDrawShortcut
  )
    return snapshot;
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      screenCaptureStore: {
        ...capture,
        state,
      },
    },
  };
}
