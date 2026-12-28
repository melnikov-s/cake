import { describe, expect, it } from "vitest";
import {
  sessionLink,
  messageReference,
  attachmentLink,
} from "../../../src/contracts/conversations/message-reference";
import { serializeModelReference } from "../../../src/contracts/model-presets/model-reference";
import {
  labelComposerReferences,
  placeReference,
  serializeSessionReference,
  splitComposerReferences,
} from "../../../src/contracts/conversations/composer-references";

describe("composer reference presentation", () => {
  it("preserves canonical IDs, exact tokens and offsets across mixed and repeated references", () => {
    const sessionId = "00000000-0000-4000-8000-000000000001";
    const model = serializeModelReference({
      provider: "fixture",
      modelId: "model",
      thinkingLevel: "off",
      fastMode: false,
    });
    const text = `Use [Session](${sessionLink(sessionId)}) and ${model}, then [Session](${sessionLink("session with spaces")}) and [Session](${sessionLink(sessionId)}).`;
    const segments = splitComposerReferences(text);
    expect(segments.map((segment) => segment.text).join("")).toBe(text);
    for (const segment of segments)
      expect(text.slice(segment.start, segment.end)).toBe(segment.text);
    expect(
      segments.filter((segment) => segment.sessionId).map((segment) => segment.sessionId),
    ).toEqual([sessionId, "session with spaces", sessionId]);
    expect(segments.filter((segment) => segment.model)).toHaveLength(1);
  });

  it("leaves exact-message, attachment, invalid and ordinary links literal", () => {
    const text = `[Message](${messageReference("session", "entry")}) [Attachment](${attachmentLink("session", "file")}) [Bad](cake://session/%2F) [Other](https://example.com) [Bad](cake://session/id?unknown=value)`;
    expect(splitComposerReferences(text)).toEqual([{ text, start: 0, end: text.length }]);
  });

  it("names a session by its title for people and by its full ID for agents", () => {
    const sessionId = "00000000-0000-4000-8000-000000000001";
    const token = serializeSessionReference(sessionId, " [WIP] Fix\n the C:\\ path ");
    expect(token).toBe(`[(WIP) Fix the C: path](cake://session/${sessionId})`);
    expect(splitComposerReferences(token)).toEqual([
      {
        text: token,
        start: 0,
        end: token.length,
        sessionId,
        sessionTitle: "(WIP) Fix the C: path",
      },
    ]);
    expect(serializeSessionReference(sessionId)).toBe(`[Session](cake://session/${sessionId})`);
  });

  it("reads as titles where chips cannot be shown", () => {
    const model = serializeModelReference({
      provider: "fixture",
      modelId: "sol",
      thinkingLevel: "high",
      fastMode: false,
    });
    const text = `Compare ${serializeSessionReference("a", "Check tests")} and ${serializeSessionReference("b")} on ${model}.`;
    expect(labelComposerReferences(text)).toBe("Compare Check tests and Session on sol · high.");
  });

  it.each([
    ["an empty message", "|", "REF |"],
    ["the end of a word", "See|", "See REF |"],
    ["between words", "See |the plan", "See REF |the plan"],
    ["before a space", "See| the plan", "See REF |the plan"],
    ["before punctuation", "See |.", "See REF|."],
    ["inside brackets", "(|)", "(REF|)"],
    ["the end of a line", "See |\nthe plan", "See REF |\nthe plan"],
  ])("places a reference at %s without joining it to a word", (_place, text, expected) => {
    const { value, cursor } = placeReference(text.replace("|", ""), text.indexOf("|"), "REF");
    expect(`${value.slice(0, cursor)}|${value.slice(cursor)}`).toBe(expected);
  });
});
