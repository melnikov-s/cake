import { signal } from "r-state-tree";
import { hasTouchScreen } from "./phone-layout";

/**
 * Keys that no on-screen keyboard of iOS has. Safari reports its other keys like those of a real
 * keyboard, `code` included, and the large iPad's on-screen keyboard has Tab, Caps Lock and Shift.
 */
export function provesKeyboard({
  key,
  metaKey,
  ctrlKey,
  altKey,
}: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">) {
  return (
    metaKey ||
    ctrlKey ||
    altKey ||
    /^(Meta|Control|Alt|Escape|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|F\d{1,2})$/.test(
      key,
    )
  );
}

const keyboardSeen = signal(false);

/**
 * Whether tooltips, menus and hints name keys. A page can't ask whether a keyboard is connected, so
 * on a touch screen they wait for a key press that proves it. Shortcuts work in any case.
 */
export const showsShortcuts = () => keyboardSeen.value || !hasTouchScreen();

// On window, so it runs before handlers that stop the event. Stores also load without a DOM.
if ("window" in globalThis)
  window.addEventListener(
    "keydown",
    function notice(event) {
      if (!provesKeyboard(event)) return;
      keyboardSeen.value = true;
      window.removeEventListener("keydown", notice, true);
    },
    true,
  );
