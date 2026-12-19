import { expect, it } from "vitest";
import { projectTodoAttentionDetail } from "../../../src/contracts/projects/project-todos";

const title = "Clean up title-bar icons";

it.each([
  "Open linked result",
  "open linked result.",
  "Open result",
  "Open result:",
  `Open result: ${title}`,
  `Open linked result: ${title}`,
  `Open result: ${title.slice(0, 10)}…`,
])("hides generic result reason %j that only restates the title", (attentionReason) => {
  expect(projectTodoAttentionDetail({ title, attentionReason })).toBeUndefined();
});

it.each([
  "Review the worktree before proceeding. Merge failed: resolve the conflicts.",
  "Review session resolution; the work was already merged. Session is active.",
  "Choose between sidebar and tabs",
  "Open result: Different task",
  `Open result: ${title} first`,
  "Open linked results and decide which ships",
])("keeps meaningful reason %j", (attentionReason) => {
  expect(projectTodoAttentionDetail({ title, attentionReason })).toBe(attentionReason);
});

it.each([
  "Task completed without automatic landing. Auto-merge unavailable: the project’s Auto-merge setting is off.",
  "Auto-merge is off. Review the changes and merge manually if appropriate.",
  "Task completed without automatic landing. No validated merge readiness was declared. If the task should land, complete fresh validation and declare readiness in a new turn.",
])("omits routine merge details from compact lists: %s", (attentionReason) => {
  expect(projectTodoAttentionDetail({ title, attentionReason })).toBeUndefined();
});

it("keeps the specific blocker without the automatic landing preamble", () => {
  const attentionReason =
    "Task completed without automatic landing. The session revoked merge readiness";
  expect(projectTodoAttentionDetail({ title, attentionReason })).toBe(
    "The session revoked merge readiness",
  );
});

it("has no detail without a reason", () => {
  expect(projectTodoAttentionDetail({ title })).toBeUndefined();
});

it("hides saved automatic reasons for long legacy titles", () => {
  const long = `Give the sidebar visual hierarchy ${"and more detail ".repeat(10)}`.trim();
  const reason = `Open result: ${long.slice(0, 66)}…`;
  expect(projectTodoAttentionDetail({ title: long, attentionReason: reason })).toBeUndefined();
});
