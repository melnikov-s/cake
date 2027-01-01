import { expect, it } from "vitest";
import { withoutSpoken } from "../../../src/renderer/speech/spoken-draft";

it.each([
  ["everything that was said", "move this over there", ["move this", "over there"], ""],
  ["only speech around typed text", "Please move this now", ["move this"], "Please now"],
  ["the last of two equal words", "stop or stop", ["stop"], "stop or"],
  ["no part of a longer word", "a stopwatch", ["stop"], "a stopwatch"],
  [
    "no speech that the user has edited",
    "move that over there",
    ["move this", "over there"],
    "move that",
  ],
  ["nothing without speech", "typed text", [], "typed text"],
])("removes %s", (_name, draft, spoken, rest) => {
  expect(withoutSpoken(draft, spoken)).toBe(rest);
});
