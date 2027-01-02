/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { renderChatSurface } from "./chat-surface-workflow-fixture";

const todoId = "00000000-0000-4000-8000-000000000011";
const opened = (fields: Partial<Extract<UiPart, { kind: "context" }>>): UiPart => ({
  kind: "context",
  id: "task-discussion-turn",
  title: "You opened Needs attention",
  text: "Fix login",
  taskTodoId: todoId,
  ...fields,
});
const answer: UiPart = {
  kind: "text",
  id: "answer",
  role: "assistant",
  text: "Choose a page.",
  status: "complete",
};
afterEach(cleanup);

const longTitle =
  "Recover the unsent message after a cold start on phones when the connection to the Mac drops during sign-in, and keep its attachments";

it.each([
  { openedFrom: "attention", label: "You opened Needs attention", attentionIcons: 1 },
  { openedFrom: "recommended", label: "You opened a suggested to-do", attentionIcons: 0 },
] as const)(
  "shows the full title of a to-do opened from $openedFrom, with its reason in the tooltip",
  ({ openedFrom, label, attentionIcons }) => {
    using _surface = renderChatSurface({
      parts: [
        opened({ title: label, text: longTitle, openedFrom, openedReason: "Choose a page" }),
        answer,
      ],
    });
    const row = document.querySelector('[data-slot="task-discussion"]')!;
    expect(row.textContent).toBe(`${label}: ${longTitle}`);
    // jsdom has no layout, so this only guards against the classes that cut text off.
    expect(row.outerHTML).not.toMatch(/truncate|line-clamp|nowrap/);
    expect(row.getAttribute("data-tooltip")).toBe("Choose a page");
    expect(row.querySelectorAll(".text-attention-ink svg")).toHaveLength(attentionIcons);
    // Nothing was typed, so there is no message to copy or edit.
    expect(row.closest('[data-slot="transcript-item"]')!.querySelector("button")).toBeNull();
  },
);

it("shows an older opened to-do without a title", () => {
  using _surface = renderChatSurface({
    parts: [opened({ title: "You opened a to-do", text: "" }), answer],
  });
  expect(document.querySelector('[data-slot="task-discussion"]')!.textContent).toBe(
    "You opened a to-do",
  );
  expect(document.querySelector(".text-attention-ink")).toBeNull();
});
