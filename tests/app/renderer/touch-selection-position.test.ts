import { expect, it } from "vitest";
import { touchSelectionActionTop } from "../../../src/renderer/lib/touch-selection-position";

const height = 50;
/** On a screen of 700px, by default without anything docked at its bottom. */
const top = (
  selection: { top: number; bottom: number },
  { docked = Infinity, menuBelow = false, bottom = 700 } = {},
) => touchSelectionActionTop({ selection, visible: { top: 0, bottom }, docked, height, menuBelow });

it("goes just below the text and its handle when the menu is above", () => {
  expect(top({ top: 300, bottom: 340 })).toBe(364);
});

it("leaves room for a menu below the text", () => {
  expect(top({ top: 30, bottom: 70 })).toBe(158);
  expect(top({ top: 300, bottom: 340 }, { menuBelow: true })).toBe(428);
});

it("goes above the menu when nothing fits under the text", () => {
  // The menu needs the 64px above the text.
  expect(top({ top: 600, bottom: 660 })).toBe(478);
  expect(top({ top: 600, bottom: 660 }, { menuBelow: true })).toBe(478);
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
  expect(top({ top: 280, bottom: 320 }, { bottom: 360 })).toBe(158);
});

it("stays above a composer docked over the text", () => {
  const docked = 560;
  const lowest = docked - 8 - height;
  // Text that continues behind the composer or past the screen.
  expect(top({ top: 200, bottom: 620 }, { docked })).toBe(lowest);
  expect(top({ top: -200, bottom: 900 }, { docked })).toBe(lowest);
  // It starts so low that the menu above it would be in that place.
  expect(top({ top: 530, bottom: 620 }, { docked })).toBe(408);
  // It ends just above the composer.
  expect(top({ top: 500, bottom: 540 }, { docked })).toBe(378);
  // Wherever the text is, the actions never reach the composer.
  for (const menuBelow of [false, true])
    for (let start = -900; start < 900; start += 20)
      for (const length of [20, 200, 900])
        expect(
          top({ top: start, bottom: start + length }, { docked, menuBelow }),
        ).toBeLessThanOrEqual(lowest);
});
