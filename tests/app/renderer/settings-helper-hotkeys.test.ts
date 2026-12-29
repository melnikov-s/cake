import { expect, it } from "vitest";
import { parseHotkeyBinding } from "../../../src/renderer/settings-helper/hotkey-binding";

it.each([
  ["Mod+Shift+K", "Mod+Shift+K"],
  ["cmd shift k", "Mod+Shift+K"],
  ["shift+command+k", "Mod+Shift+K"],
  ["option + f5", "Alt+F5"],
  ["F12", "F12"],
  ["mod+arrowup", "Mod+ArrowUp"],
  ["AltRight", "AltRight"],
])("stores %s as %s", (written, stored) => {
  expect(parseHotkeyBinding(written)).toBe(stored);
});

it.each(["", "k", "Shift+K", "Mod", "Mod+Shift", "Mod+Banana", "Hyper+K", "F13"])(
  "refuses %j, which would block typing or can't be pressed",
  (written) => {
    expect(parseHotkeyBinding(written)).toBeUndefined();
  },
);
