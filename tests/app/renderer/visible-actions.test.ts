import { expect, it } from "vitest";
import { visibleActions } from "../../../src/renderer/lib/visible-actions";

const actions = [{ id: "a" }, { id: "b" }, { id: "send", prominent: true }, { id: "c" }];
const widths = [30, 30, 60, 30];
const visible = (available: number) => [...visibleActions(actions, widths, available, 32)];

it("shows every button that fits and keeps prominent ones longest", () => {
  // 150 for the buttons and 3 gaps of 4.
  expect(visible(162)).toEqual(["a", "b", "send", "c"]);
  expect(visible(161)).toEqual(["send", "a"]);
  expect(visible(96)).toEqual(["send"]);
  expect(visible(80)).toEqual([]);
});

it("shows all of them until the toolbar has a size", () => {
  expect(visible(0)).toEqual(["a", "b", "send", "c"]);
});
