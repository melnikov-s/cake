import { expect, it } from "vitest";
import { touchSelectionActionTop } from "../../../src/renderer/lib/touch-selection-position";

const visible = { top: 0, bottom: 700 };
const height = 50;
const top = (selection: { top: number; bottom: number }, menuBelow = false) =>
  touchSelectionActionTop({ selection, visible, height, menuBelow });

it("goes just below the text and its handle when the menu is above", () => {
  expect(top({ top: 300, bottom: 340 })).toBe(364);
});

it("leaves room for a menu below the text", () => {
  expect(top({ top: 30, bottom: 70 })).toBe(158);
  expect(top({ top: 300, bottom: 340 }, true)).toBe(428);
});

it("goes above the menu when nothing fits under the text", () => {
  // The menu needs the 64px above the text.
  expect(top({ top: 600, bottom: 660 })).toBe(478);
});

it("stays visible for text longer than the screen", () => {
  const lowest = 642;
  expect(top({ top: -200, bottom: 900 })).toBe(lowest);
  expect(top({ top: 200, bottom: 900 })).toBe(lowest);
  expect(top({ top: -200, bottom: 690 })).toBe(lowest);
  // The menu fits under the end of the text, but nothing fits under the menu.
  expect(top({ top: -200, bottom: 600 })).toBe(8);
  expect(top({ top: -200, bottom: 300 })).toBe(388);
});

it("stays visible while the text is scrolled away", () => {
  expect(top({ top: -900, bottom: -800 })).toBe(8);
  expect(top({ top: 900, bottom: 940 })).toBe(642);
});

it("stays above the keyboard", () => {
  expect(
    touchSelectionActionTop({
      selection: { top: 280, bottom: 320 },
      visible: { top: 0, bottom: 360 },
      height,
      menuBelow: false,
    }),
  ).toBe(158);
});
