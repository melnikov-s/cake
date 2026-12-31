import { describe, expect, it } from "vitest";
import { speechMarkdown } from "../../../src/utils/speech-code";
import { takeSpokenPhrases } from "../../../src/renderer/speech/spoken-text";
import { addPresentationModeReminder } from "../../../src/contracts/conversations/presentation-mode-reminders";

// Basic sentence ordering is covered by conversation-mode-workflow. Keep the
// parser's split delimiters, Unicode punctuation, absolute source offsets and
// synthesis-size invariants here rather than duplicate every lexical edge in UI.
describe("spoken assistant prose parser", () => {
  it("holds commas, semicolons and colons inside sentences and preserves contractions", () => {
    const first = takeSpokenPhrases("Well, this isn’t done; here’s why: more", 0, false);
    expect(first.phrases).toEqual([]);
    expect(first.consumedCharacters).toBe(0);
    const text = "Well, this isn’t done; here’s why: more context. Tail";
    const next = takeSpokenPhrases(text, first.consumedCharacters, false);
    expect(next.phrases).toEqual(["Well, this isn’t done; here’s why: more context."]);
    expect(takeSpokenPhrases(text, next.consumedCharacters, true).phrases).toEqual(["Tail"]);
    expect(takeSpokenPhrases("He said, ‘It isn't done.’ Next", 0, false).phrases).toEqual([
      "He said, ‘It isn't done.’",
    ]);
  });
  it("releases the last sentence once the agent goes on to a tool call, but no markup that is still open", () => {
    const heard = (text: string) => takeSpokenPhrases(text, 0, false, true).phrases;
    expect(takeSpokenPhrases("I'll check.", 0, false).phrases).toEqual([]);
    expect(heard("I'll check.")).toEqual(["I'll check."]);
    expect(heard("Let me check:")).toEqual(["Let me check:"]);
    expect(heard("Checking. Run `rm -rf")).toEqual(["Checking."]);
    expect(heard("Checking.\n```ts\nrun();")).toEqual(["Checking."]);
    expect(heard("Checking.\n| A | B")).toEqual(["Checking."]);
    // A provider may still add to the text. Nothing is repeated.
    const { consumedCharacters } = takeSpokenPhrases("I'll check.", 0, false, true);
    expect(takeSpokenPhrases("I'll check. Now.", consumedCharacters, true).phrases).toEqual([
      "Now.",
    ]);
  });
  it("keeps the same raw speech cutoff for every two cuts through the fences, header and payload", () => {
    const code = "Public.\n```ts\nline;";
    for (const [prefix, breaks] of [
      [code + "\n```", []],
      [code + "\n  \t", [code.length]],
    ] as const) {
      const raw = prefix + "[[cake:display]] More:\n```\nPrivate details.\n```";
      for (let i = 0; i <= raw.length; i++) {
        for (let j = i; j <= raw.length; j++) {
          const slots = [0, i, j, ...breaks].sort((a, b) => a - b);
          const { privacyEnd } = speechMarkdown(raw, slots, breaks);
          expect(privacyEnd, `cuts at ${i},${j}`).toBe(prefix.length);
        }
      }
    }
  });
  it("skips fenced code and tables even when their delimiters arrive across streamed updates", () => {
    const chunks = [
      "Intro. \n`",
      "``ts\nconst x = 1;\n",
      "```\n| A | B |\n| --- | --- |\n| 1 | 2 |\nDone.\n",
    ];
    let text = "",
      offset = 0;
    const heard: string[] = [];
    for (const chunk of chunks) {
      text += chunk;
      const result = takeSpokenPhrases(text, offset, false);
      heard.push(...result.phrases);
      offset = result.consumedCharacters;
    }
    expect(heard).toEqual(["Intro.", "Done."]);
  });
  it("keeps long outer fences open across shorter or language-bearing inner markers and resumes prose once", () => {
    for (const character of ["`", "~"]) {
      const chunks = [
        `Intro.\n${character.repeat(2)}`,
        `${character.repeat(2)}markdown\n`,
        `${character.repeat(3)}ts\nSecret code sentence.\n`,
        `${character.repeat(3)}\nMore secret code.\n`,
        `${character.repeat(4)}not-a-close\nStill secret.\n`,
        `${character.repeat(5)}  \nFollowing prose.\n`,
      ];
      let text = "",
        offset = 0;
      const heard: string[] = [];
      for (const chunk of chunks) {
        text += chunk;
        const result = takeSpokenPhrases(text, offset, false);
        expect(result.consumedCharacters).toBeGreaterThanOrEqual(offset);
        heard.push(...result.phrases);
        offset = result.consumedCharacters;
      }
      expect(heard).toEqual(["Intro.", "Following prose."]);
      const settled = takeSpokenPhrases(text, offset, true);
      expect(settled.phrases).toEqual([]);
      expect(settled.consumedCharacters).toBe(text.length);
      expect(takeSpokenPhrases(text, settled.consumedCharacters, true).phrases).toEqual([]);
    }
  });
  it("removes presentation markup and speaks link labels rather than raw URLs", () => {
    const raw = addPresentationModeReminder(
      "**Read** [the guide](https://example.com) now.\n",
      "normal",
      "browser",
    );
    expect(takeSpokenPhrases(raw, 0, true).phrases.join(" ")).toBe("Read the guide now.");
  });
  it("uses absolute raw offsets so skipped code, appended text and final flush neither repeat nor lose prose", () => {
    let raw = "One.\n```js\nconst a = 1;\n```\nTail";
    const first = takeSpokenPhrases(raw, 0, false);
    expect(first.phrases).toEqual(["One."]);
    raw += " end";
    const last = takeSpokenPhrases(raw, first.consumedCharacters, true);
    expect(last.phrases).toEqual(["Tail end"]);
    expect(last.consumedCharacters).toBe(raw.length);
    expect(takeSpokenPhrases(raw, last.consumedCharacters, true).phrases).toEqual([]);
  });
  it("never reads inline, indented, or unfinished code, even after splits inside a sentence", () => {
    const raw = "Use `secret. More.` here.\n    private();\nNext. `unfinished. ";
    let consumed = 0;
    const phrases: string[] = [];
    for (let i = 1; i <= raw.length; i++) {
      const result = takeSpokenPhrases(raw.slice(0, i), consumed, i === raw.length);
      phrases.push(...result.phrases);
      consumed = result.consumedCharacters;
    }
    // A backtick that never closes is a typo, not code, once the answer is complete.
    expect(phrases).toEqual(["Use here.", "Next.", "unfinished."]);
  });
  const stream = (raw: string) => {
    let consumed = 0;
    const phrases: string[] = [];
    for (let i = 1; i <= raw.length; i++) {
      const result = takeSpokenPhrases(raw.slice(0, i), consumed, i === raw.length);
      phrases.push(...result.phrases);
      consumed = result.consumedCharacters;
    }
    return phrases;
  };
  it("keeps speaking after a stray backtick, but never the code after it", () => {
    for (const [raw, expected] of [
      ["Press the ` key now. Then wait.\n\nDone.", ["Press the key now.", "Then wait.", "Done."]],
      ["It didn`t start.\n\nRun `npm run secret` again.", ["It didn't start.", "Run again."]],
      ["One ` tick.\n```\nsecret();\n```\nAfter.", ["One tick.", "After."]],
      ["Escaped \\` is fine. So is this.", ["Escaped is fine.", "So is this."]],
    ] as const) {
      expect(stream(raw), raw).toEqual(expected);
      expect(takeSpokenPhrases(raw, 0, true).phrases.join(" "), raw).toBe(expected.join(" "));
    }
  });
  it("speaks prose that contains a pipe and skips real tables", () => {
    for (const [raw, expected] of [
      ["Choose yes | no. Then save.\nDone.", ["Choose yes no.", "Then save.", "Done."]],
      ["Intro.\n\nName | Size\n--- | ---\na | 1\n\nAfter.", ["Intro.", "After."]],
      ["Intro.\n\n| Name | Size |\n| --- | --- |\n| a | 1 |\n\nAfter.", ["Intro.", "After."]],
    ] as const) {
      expect(stream(raw), raw).toEqual(expected);
      expect(takeSpokenPhrases(raw, 0, true).phrases.join(" "), raw).toBe(expected.join(" "));
    }
  });
  it("returns no phrase that has only punctuation, which an engine answers with no audio", () => {
    expect(takeSpokenPhrases("`npm test`.\n\n— ✅", 0, true).phrases).toEqual([]);
  });
  it("bounds every synthesis phrase to 2000 characters without truncating the visible answer", () => {
    const text = "word ".repeat(1300);
    const result = takeSpokenPhrases(text, 0, true);
    expect(result.phrases.every((phrase) => phrase.length <= 2000)).toBe(true);
    expect(result.phrases.join(" ")).toBe(text.trim());
    expect(result.consumedCharacters).toBe(text.length);
  });
});
