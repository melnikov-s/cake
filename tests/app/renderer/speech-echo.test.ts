import { describe, expect, it } from "vitest";
import { separateEcho, withoutVoice } from "../../../src/renderer/speech/echo";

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
    ["the public interface no I mean the other box", "no I mean the other box"],
  ])("keeps only the new words of %j", (heard, rest) =>
    expect(separateEcho(heard, spoken).user).toBe(rest),
  );
});

describe("what the user says while Cake speaks", () => {
  const voice = [{ text: spoken, from: 1_000, until: 6_000 }];
  const policy = { interruptionWords: 4, shortCommands: true };
  /** Words of 300 ms each, from a moment on the clock. */
  const said = (text: string, from: number) =>
    text.split(" ").map((word, index) => ({
      text: word,
      startMs: from + index * 300,
      endMs: from + index * 300 + 250,
    }));
  const own = (words: ReturnType<typeof said>, afterEcho = false) =>
    withoutVoice({ text: words.map(({ text }) => text).join(" "), words }, voice, afterEcho, policy)
      .text;

  it.each(["yes", "no thanks", "the public one is fine", "Put the queue below, please."])(
    "keeps %j",
    (heard) => expect(own(said(heard, 2_000))).toBe(heard),
  );

  it("removes the voice, but keeps the same words from before and after it", () => {
    expect(own(said("moved the queue to the left", 2_000))).toBe("");
    expect(own(said("moved the queue", 0))).toBe("moved the queue");
    expect(own(said("moved the queue to the left", 7_000))).toBe("moved the queue to the left");
    expect(
      own([...said("delete it", 0), ...said("do you want the public interface next to it", 1_200)]),
    ).toBe("delete it");
  });

  it("takes a few words beside the voice for what the recognizer made of it", () => {
    expect(own(said("the public interface nexus tweet", 2_000))).toBe("");
    expect(own(said("the public interface no I mean your other box", 2_000))).toBe(
      "no I mean your other box",
    );
    // The echo right before it was removed already.
    expect(own(said("interface no I mean your other box", 2_000), true)).toBe(
      "no I mean your other box",
    );
  });

  it("decides without times from all the words", () => {
    const text = "do you want the public interface";
    expect(withoutVoice({ text }, voice, false, policy).text).toBe("");
    expect(withoutVoice({ text }, [], false, policy).text).toBe(text);
  });
});
