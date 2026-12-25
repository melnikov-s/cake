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

it("shows an opened attention item as a badge in the user's place, with its reason", () => {
  using _surface = renderChatSurface({
    parts: [opened({ openedFrom: "attention", openedReason: "Choose a page" }), answer],
  });
  const row = document.querySelector('[data-slot="task-discussion"]')!;
  expect(row.textContent).toBe("You opened Needs attention · Fix login");
  expect(row.className).toContain("justify-end");
  expect(row.querySelector(".text-attention-ink svg")).not.toBeNull();
  expect(row.querySelector("[title]")!.getAttribute("title")).toBe("Fix login — Choose a page");
  // Nothing was typed, so there is no message to copy or edit.
  expect(row.closest('[data-slot="transcript-item"]')!.querySelector("button")).toBeNull();
});

it("shows Recommended next and an older opened to-do without the attention icon", () => {
  using _surface = renderChatSurface({
    parts: [
      opened({ title: "You opened Recommended next", openedFrom: "recommended" }),
      { ...answer, id: "first" },
      opened({ id: "task-discussion-older", title: "You opened a to-do", text: "" }),
      answer,
    ],
  });
  const rows = [...document.querySelectorAll('[data-slot="task-discussion"]')];
  expect(rows.map(({ textContent }) => textContent)).toEqual([
    "You opened Recommended next · Fix login",
    "You opened a to-do",
  ]);
  expect(document.querySelector(".text-attention-ink")).toBeNull();
});
