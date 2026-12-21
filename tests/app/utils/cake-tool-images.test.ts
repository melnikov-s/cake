import { expect, it } from "vitest";
import { toolImagesAreConversationResults, type ToolPart } from "../../../src/utils/cake-tool";

const part = (text: string): ToolPart => ({
  kind: "tool",
  id: "call",
  name: "cake",
  command: "widgets.present",
  input: "{}",
  state: "success",
  outputContent: [
    { type: "text", text },
    { type: "image", mimeType: "image/png", data: "AAAA" },
  ],
});

it("keeps the screenshot of an unpublished widget with the agent's work, not in the conversation", () => {
  expect(
    toolImagesAreConversationResults(
      part(JSON.stringify({ status: "review-required", candidate: "one" }, null, 2)),
    ),
  ).toBe(false);
  expect(
    toolImagesAreConversationResults(part(JSON.stringify({ exactRef: "cake://artifact/a@r1" }))),
  ).toBe(true);
  expect(toolImagesAreConversationResults(part("Not JSON"))).toBe(true);
});
