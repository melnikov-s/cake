import { expect, it } from "vitest";
import {
  antigravityPrompt,
  isContinuationText,
  userParts,
} from "../../../../src/services/integrations/builtin/antigravity/input";
import { orderingAnnotation } from "../../../fixtures/user-message-content";

it("shows a message that is only a comment, under its own ID", () => {
  const [block] = antigravityPrompt(
    {
      turnId: "turn",
      delivery: "prompt",
      text: "",
      attachments: [{ kind: "annotation", annotations: [orderingAnnotation] }],
    },
    [],
  );
  const text = block?.type === "text" ? block.text : "";
  expect(isContinuationText(text)).toBe(false);
  expect(userParts("entry", text)).toMatchObject([
    { kind: "text", role: "user", entryId: "entry", text: "", turnId: "turn" },
    { kind: "annotation", annotations: [orderingAnnotation] },
  ]);
});
