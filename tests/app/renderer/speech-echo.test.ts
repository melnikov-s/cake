import { describe, expect, it } from "vitest";
import { separateEcho } from "../../../src/renderer/speech/echo";

const spoken =
  "I moved the queue to the left. Do you want the public interface next to it, or below?";

describe("Cake's own voice in the microphone", () => {
  it.each([
    "moved the queue to the left",
    "do you want the public interface",
    // The recognizer hears some words wrong, or joins two.
    "I moved a queue to the left",
    "do you want the public inter face next to it",
    // The microphone hears the end of one sentence and the beginning of the next.
    "to the left. Do you want",
    // Only the end of the voice.
    "Or below.",
  ])("leaves nothing of %j", (heard) => expect(separateEcho(heard, spoken).user).toBe(""));

  it.each(["", "stop", "wait", "yes", "queue below", "no thanks", "that one over there please"])(
    "keeps %j",
    (heard) => expect(separateEcho(heard, spoken).user).toBe(heard),
  );

  it("never hides a command, also when Cake just said that word", () => {
    expect(separateEcho("Stop.", "Do you want to stop here?").user).toBe("Stop.");
  });

  it.each([
    // An echo that was hardly recognized has few words that Cake did not say.
    ["you wander the public in a face", "wander in a face"],
    ["the public interface no I mean the other box", "no i mean the other box"],
  ])("keeps only the new words of %j", (heard, rest) =>
    expect(separateEcho(heard, spoken).user).toBe(rest),
  );
});
