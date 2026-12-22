import type { Message } from "@earendil-works/pi-durable-ai";
import { expect, it } from "vitest";
import { durableContextInspection } from "../../../../src/services/pi-durable/durable-context-inspection";

it("separates committed topic recall, instructions and active originals without changing context", () => {
  const directory =
    '<project-topic-recall>\n{"active":[{"id":"topic-2","title":"Interface"}]}\n</project-topic-recall>';
  const delta: Message = {
    role: "user",
    content: '<project-topic-recall>\n{"changes":[]}\n</project-topic-recall>',
    timestamp: 2,
  };
  const messages: Message[] = [
    {
      role: "system",
      content:
        "Coordinator instructions\n\n<cake-chat-instructions>\nAlways ask before merging\n</cake-chat-instructions>",
      timestamp: 0,
    },
    {
      role: "user",
      content: `<current-time>Backend clock (UTC): 2026-01-01T00:00:00Z</current-time>\n\n${directory}`,
      timestamp: 1,
    },
    delta,
    { role: "user", content: "The current request", timestamp: 3 },
    { ...delta, timestamp: 4 },
  ];
  const original = structuredClone(messages);
  const context = durableContextInspection(messages, "/scratch", messages[1], new Set([delta]));
  expect(context.sources.find(({ title }) => title === "System prompt")?.text).toBe(
    "Coordinator instructions",
  );
  expect(context.sources.find(({ title }) => title === "Cake Chat instructions")?.text).toBe(
    "Always ask before merging",
  );
  expect(
    context.sources.filter(({ title }) => title === "Topic recall").map(({ text }) => text),
  ).toEqual([directory, delta.content]);
  expect(context.sources.find(({ id }) => id === "messages")?.children).toEqual([
    expect.objectContaining({ text: "The current request" }),
    expect.objectContaining({ text: delta.content }),
  ]);
  expect(context.sources.find(({ title }) => title === "Clock")?.text).toContain("2026-01-01");
  expect(messages).toEqual(original);
});
