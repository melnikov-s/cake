import { expect, it } from "vitest";
import { isInvented } from "../../../src/renderer/speech/invented-words";

// Measured with the real engine, for public recordings of noises and of people.
it.each([
  ["a cough", 0.21, 0.02, true],
  ["a knock that the recognizer is fairly sure of", 0.61, 0.01, true],
  ["a sound like a voice that fits no word", 0.14, 0.3, true],
  ["a normal yes", 0.6, 0.61, false],
  ["a very quiet yes", 0.55, 0.17, false],
  ["an unclear yeah", 0.28, 0.6, false],
  ["certain words", 1, 0, false],
  ["certain speech", 0, 1, false],
])("judges %s", (_name, confidence, speech, invented) => {
  expect(isInvented({ confidence, speech })).toBe(invented);
});

it("believes words without evidence", () => {
  expect(isInvented(undefined)).toBe(false);
});
