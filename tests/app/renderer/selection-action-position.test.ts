import { expect, it } from "vitest";
import { selectionActionPosition } from "../../../src/renderer/lib/selection-action-position";

const pill = { width: 240, height: 34 };
const viewport = { width: 800, height: 600 };
const selection = { left: 16, right: 796, top: 100, bottom: 180 };

it("tracks the focus line, not the longest line of the selection", () => {
  const end = { ...selection, right: 320, top: 160 };
  expect(selectionActionPosition(selection, end, false, pill, viewport)).toEqual({
    left: 200,
    top: 188,
  });
});

it("flips above a multiline selection at the lower right edge", () => {
  const bounds = { ...selection, top: 500, bottom: 590 };
  expect(selectionActionPosition(bounds, bounds, false, pill, viewport)).toEqual({
    left: 552,
    top: 458,
  });
});

it("uses the start for backwards selections and flips below at the top left edge", () => {
  expect(selectionActionPosition(selection, selection, true, pill, viewport)).toEqual({
    left: 8,
    top: 58,
  });
  const bounds = { ...selection, top: 2 };
  expect(selectionActionPosition(bounds, bounds, true, pill, viewport)).toEqual({
    left: 8,
    top: 188,
  });
});

it("uses the free side margin when neither top nor bottom has space", () => {
  const bounds = { ...selection, left: 300, top: -50, bottom: 599 };
  expect(selectionActionPosition(bounds, { ...bounds, top: 580 }, false, pill, viewport)).toEqual({
    left: 52,
    top: 558,
  });
});
