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
it("leaves literal markup in user and ordinary assistant code examples untouched", () => {
  const text = "Example: `[[cake:answer]]`";
  expect(partsFromMessage(durableAnswer(text), "a")).toMatchObject([{ text }]);
  expect(partsFromMessage({ role: "user", content: "[[cake:answer]] literal" }, "u")).toMatchObject(
    [{ text: "[[cake:answer]] literal" }],
  );
});
