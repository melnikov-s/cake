/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { provesKeyboard } from "../../../src/renderer/lib/shortcut-hints";

const press = (key: string, modifiers: KeyboardEventInit = {}) =>
  provesKeyboard(new KeyboardEvent("keydown", { key, ...modifiers }));

it.each(["Escape", "ArrowUp", "ArrowLeft", "Home", "PageDown", "F5", "Meta", "Control", "Alt"])(
  "knows a real keyboard by %s",
  (key) => expect(press(key)).toBe(true),
);

it.each(["metaKey", "ctrlKey", "altKey"])("knows a real keyboard by a letter with %s", (modifier) =>
  expect(press("j", { [modifier]: true })).toBe(true),
);

// "Fine" is a word that the on-screen keyboard completes; Safari can report it as one key.
it.each([
  "a",
  "F",
  "Fine",
  "1",
  " ",
  "Enter",
  "Backspace",
  "Tab",
  "CapsLock",
  "Dead",
  "Unidentified",
])("does not take %j for a real keyboard", (key) => expect(press(key)).toBe(false));
it("does not take a capital letter for a real keyboard", () =>
  expect(press("A", { shiftKey: true })).toBe(false));
