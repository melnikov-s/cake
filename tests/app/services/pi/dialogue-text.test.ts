import { expect, it } from "vitest";
import { dialogueText } from "../../../../src/services/pi/runtime/dialogue-text";

it("projects only public assistant text before joining split task and voice controls", () => {
  const prefix = '<cake-todo>{"turnId":"hidden","todoId":null}</cake-todo>[[cake:answer]]';
  for (let split = 1; split < prefix.length; split++) {
    const blocks = [
      { type: "thinking", thinking: "not public" },
      { type: "text", text: prefix.slice(0, split) },
      { type: "text", text: prefix.slice(split) + " Public." },
      { type: "toolCall", name: "not public", arguments: { text: "not public" } },
    ];
    expect(dialogueText("assistant", blocks, "toolUse"), String(split)).toBe("Public.");
  }
  expect(dialogueText("assistant", prefix + " Public.")).toBe("Public.");
  expect(dialogueText("assistant", [{ type: "text", text: "[[cake:ans" }], "aborted")).toBe("");
  expect(dialogueText("user", prefix)).toBe(prefix);
});
