import { describe, expect, it } from "vitest";
import {
  latestMessageText,
  type LatestMessage,
} from "../../../src/contracts/cake-chats/latest-messages-text";

const message: LatestMessage = {
  id: "m7",
  role: "user",
  at: "Wed 2026-12-23 16:30",
  text: "Yes",
};
/** What Cake itself says. */
const margin = (text: string) =>
  text.split(/[\n\r\u2028\u2029]/).filter((line) => !/^ {2}/.test(line));

describe("one message before a compaction", () => {
  it("has the whole text if it fits, and indents every kind of line", () => {
    const text = "One\n\nm1 user\r\nTwo\rThree\u2028Four\u2029Five";
    const shown = latestMessageText({ ...message, text });
    expect(margin(shown)).toEqual(["m7 user, Wed 2026-12-23 16:30"]);
    expect(shown.split("\n").slice(1).join("\n").replace(/^ {2}/gm, "")).toBe(text);
  });

  it.each([
    ["one long line", "x".repeat(5_000)],
    ["many short lines", "a\n".repeat(5_000)],
    ["emoji", "😀".repeat(3_000)],
  ])("keeps the start and the end of %s within the space", (_name, middle) => {
    const shown = latestMessageText({ ...message, text: `Start ${middle} End?` }, 1_001);
    expect(shown.length).toBeLessThan(1_050);
    expect(shown.length).toBeGreaterThan(800);
    expect(shown).toContain("\n  Start ");
    expect(shown).toMatch(/ End\?$/);
    expect(shown.isWellFormed()).toBe(true);
    expect(margin(shown)[1]).toMatch(
      /^\[… \d+ characters left out\. memory\.read \{"messageId":"m7"\} has all of it\. …\]$/,
    );
  });

  it("keeps the quote and the comments of a message that is cut", () => {
    const shown = latestMessageText(
      {
        ...message,
        text: "word ".repeat(2_000),
        attached: "Comment on “the header”: smaller",
        quote: { text: `Plan ${"step ".repeat(1_000)} Which one?` },
      },
      2_000,
    );
    expect(shown.length).toBeLessThan(2_100);
    expect(shown).toContain("in reply to a message:\n  Plan step");
    expect(shown).toContain("Which one?\nsaid:\n  word");
    expect(shown).toMatch(/attached:\n {2}Comment on “the header”: smaller$/);
    // Memory does not have what was quoted, so there is nothing to look up.
    expect(shown.match(/memory\.read/g)).toHaveLength(1);
  });

  it("shows a comment without text", () => {
    expect(
      latestMessageText({ ...message, text: "", attached: "Comment on “a”: b" }).split("\n"),
    ).toEqual(["m7 user, Wed 2026-12-23 16:30", "attached:", "  Comment on “a”: b"]);
  });
});
