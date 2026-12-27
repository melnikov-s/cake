import { expect, it } from "vitest";
import { integrationDialogue } from "../../../../src/services/integrations/dialogue";

it("captures completed public originals during work, not inherited, streaming or private parts", () => {
  const entries = integrationDialogue(
    {
      streaming: true,
      messages: [],
      parts: [
        { kind: "text", id: "old", role: "user", status: "complete", text: "Old prompt" },
        { kind: "text", id: "boundary", role: "assistant", status: "complete", text: "Old answer" },
        {
          kind: "text",
          id: "copy",
          role: "user",
          status: "complete",
          text: "Inherited",
          originalHistory: true,
        },
        {
          kind: "text",
          id: "ui",
          entryId: "input",
          turnId: "turn",
          role: "user",
          status: "complete",
          text: "Measure",
        },
        { kind: "reasoning", id: "private", status: "complete", text: "A guess" },
        { kind: "text", id: "a", role: "assistant", status: "complete", text: "Checking" },
        { kind: "text", id: "b", role: "assistant", status: "complete", text: "Checking" },
        { kind: "text", id: "c", role: "assistant", status: "streaming", text: "Unfinished" },
      ],
    },
    123,
    0,
    "boundary",
  );
  expect(entries).toEqual([
    { id: "input", role: "user", text: "Measure", timestamp: 123, turnId: "turn" },
    { id: "a", role: "assistant", text: "Checking", timestamp: 123 },
    { id: "b", role: "assistant", text: "Checking", timestamp: 123 },
  ]);
});
