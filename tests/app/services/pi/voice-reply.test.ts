import { expect, it } from "vitest";
import { assistantDisplayText } from "../../../../src/services/pi/runtime/voice-reply";
import { partsFromMessage } from "../../../../src/services/pi/runtime/message-projection";
import { projectSessionEntries } from "../../../../src/services/pi/runtime/session-projection";
import { durableAnswer } from "../../../fixtures/durable-chat";

it("holds every voice prefix split alongside topic metadata without exposing controls in live, stopped or saved text", () => {
  const metadata = '<cake-todo>{"turnId":"x","todoId":null}</cake-todo>';
  for (const voiceLine of ["answer", "ack", "display", "result"]) {
    const marker = "[[cake:" + voiceLine + "]]";
    for (let i = 1; i < marker.length; i++) {
      const start = metadata + marker.slice(0, i);
      const partial = durableAnswer(start);
      expect(partsFromMessage(partial, "a", true)).toEqual([]);
      expect(partsFromMessage({ ...partial, stopReason: "aborted" }, "a")).toEqual([]);
      const complete = durableAnswer("", [
        { type: "text", text: start },
        { type: "text", text: marker.slice(i) + " Summary.\nDetails." },
      ]);
      expect(assistantDisplayText(complete.content)).toBe("Summary.\nDetails.");
      expect(partsFromMessage(complete, "a", true)).toMatchObject([
        { text: "Summary.\nDetails.", voiceLine },
      ]);
      expect(partsFromMessage({ ...complete, stopReason: "length" }, "a")).toMatchObject([
        { text: "Summary.\nDetails.", voiceLine, incompleteResponse: true },
      ]);
      expect(
        projectSessionEntries([
          {
            type: "message",
            id: "1",
            parentId: null,
            timestamp: new Date().toISOString(),
            message: complete,
          },
        ]),
      ).toMatchObject([{ text: "Summary.\nDetails.", voiceLine }]);
    }
  }
});
it("keeps adjacent display details below the spoken line for every prefix split", () => {
  const marker = "[[cake:display]]";
  const slots = (texts: string[]) =>
    durableAnswer(
      "",
      texts.map((text) => ({ type: "text", text })),
    );
  for (const channel of ["answer", "ack", "result"]) {
    const first = "[[cake:" + channel + "]] Summary.";
    for (let i = 0; i <= marker.length; i++) {
      const start = marker.slice(0, i);
      const end = marker.slice(i) + " Private details.";
      if (i < marker.length)
        expect(partsFromMessage(slots([first, start]), "a")).toMatchObject([{ text: "Summary." }]);
      for (const message of [slots([first, start, end]), slots([first + start, end])]) {
        expect(assistantDisplayText(message.content)).toBe("Summary.\nPrivate details.");
        expect(partsFromMessage(message, "a", true)).toMatchObject([
          { text: "Summary.\nPrivate details.", voiceLine: channel },
        ]);
      }
    }
  }
  expect(
    partsFromMessage(slots(["Plain prose.", "[[ca", "ke:display]] Details."]), "a"),
  ).toMatchObject([{ text: "Plain prose." }, { text: "Details.", voiceLine: "display" }]);
});
it("protects ordinary multiline prose through every inline display split and incomplete prefix", () => {
  const prefix = "First line.\nPlain prose. ";
  const marker = "[[cake:display]]";
  const project = (slots: string[], streaming: boolean) =>
    partsFromMessage(
      durableAnswer(
        "",
        slots.map((text) => ({ type: "text", text })),
      ),
      "a",
      streaming,
    );
  for (const streaming of [true, false]) {
    for (let i = 1; i <= marker.length; i++) {
      const start = prefix + marker.slice(0, i);
      const end = marker.slice(i) + " Private details.";
      for (const slots of [[start + end], [start, end]]) {
        expect(project(slots, streaming)).toMatchObject([
          {
            text: prefix + "\nPrivate details.",
            speechEnd: prefix.length,
          },
        ]);
      }
      const part = project([start], streaming)[0];
      if (part?.kind !== "text") throw new Error("Missing prose");
      expect(part.text.slice(0, part.speechEnd)).toBe(prefix);
    }
  }
  const code = "Use `[[cake:display]]` here.\n~~~\n[[cake:display]] example\n~~~\nEnd.";
  expect(project([code], false)).toMatchObject([{ text: code }]);
  expect(project(["Use `", "[[cake:display]]", "` here."], true)).toMatchObject([
    { text: "Use `[[cake:display]]` here." },
  ]);
});
it("retains the order of text, thoughts and tools at all two-gap display marker cuts", () => {
  const marker = "[[cake:display]]";
  const text = (text: string) => ({ type: "text", text });
  const thinking = { type: "thinking", thinking: "Consider" };
  const tool = { type: "toolCall", id: "search", name: "read", arguments: {} };
  for (let i = 0; i <= marker.length; i++) {
    for (let j = i; j <= marker.length; j++) {
      const content = [
        text("Plain prose. " + marker.slice(0, i)),
        thinking,
        text(marker.slice(i, j)),
        tool,
        text(marker.slice(j) + " Private details."),
      ];
      for (const live of [true, false]) {
        const parts = partsFromMessage({ role: "assistant", content }, "message", live);
        expect(parts.map((part) => part.kind)).toEqual(["text", "reasoning", "tool", "text"]);
        expect(parts[0]).toMatchObject({ text: expect.stringMatching(/^Plain prose\.\s*$/) });
        expect(parts[3]).toMatchObject({
          text: expect.stringMatching(/^\s*Private details\.$/),
          voiceLine: "display",
        });
      }
    }
  }
});
it("does not expose a redundant display header split across deltas", () => {
  const prefix = "[[cake:answer]] Yes.\n\n";
  const marker = "[[cake:display]]";
  for (let i = 0; i <= marker.length; i++)
    expect(partsFromMessage(durableAnswer(prefix + marker.slice(0, i)), "a", true)).toMatchObject([
      { text: "Yes.\n\n", voiceLine: "answer" },
    ]);
  expect(assistantDisplayText(durableAnswer(prefix + marker + " Details.").content)).toBe(
    "Yes.\n\nDetails.",
  );
});
it("preserves ambiguous raw display boundaries in visible inline code across every marker split", () => {
  const literal = "Write `const marker = '[[cake:display]]';` in this file.";
  const marker = "[[cake:display]]";
  const start = literal.indexOf(marker);
  const check = (slots: string[]) => {
    const message = durableAnswer(
      "",
      slots.map((text) => ({ type: "text", text })),
    );
    expect(assistantDisplayText(message.content)).toEqual(literal);
    for (const live of [true, false])
      expect(partsFromMessage(message, "example", live)).toMatchObject([{ text: literal }]);
  };
  check([literal]);
  for (let i = start; i <= start + marker.length; i++)
    check([literal.slice(0, i), literal.slice(i)]);
});
it("leaves literal markup in user and ordinary assistant code examples untouched", () => {
  const text = "Example: `[[cake:answer]]`";
  const details = "Example.\n\n```\n[[cake:display]] literal\n```";
  expect(assistantDisplayText(durableAnswer("[[cake:answer]] " + details).content)).toBe(details);
  expect(partsFromMessage(durableAnswer(text), "a")).toMatchObject([{ text }]);
  expect(partsFromMessage({ role: "user", content: "[[cake:answer]] literal" }, "u")).toMatchObject(
    [{ text: "[[cake:answer]] literal" }],
  );
});
