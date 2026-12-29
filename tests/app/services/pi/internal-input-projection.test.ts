import { expect, it } from "vitest";
import { formatSessionDigestReminder } from "../../../../src/contracts/cake-chats/session-digest-reminder";
import { passiveNoticeContext } from "../../../../src/contracts/conversations/passive-notice";
import { partsFromMessage } from "../../../../src/services/pi/runtime/message-projection";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import {
  passiveNoticeParts,
  admittedIncomingParts,
  queuedAutomaticInputPart,
  type AutomaticInput,
} from "../../../../src/services/pi/runtime/internal-input-projection";

const row: Extract<UiPart, { kind: "text" }> = {
  id: "queued-1",
  kind: "text",
  role: "user",
  text: "Hidden model prompt",
  status: "complete",
  deliveryState: "queued",
  queuedInput: {
    itemId: "20000000-0000-4000-8000-000000000001",
    text: "Hidden model prompt",
    attachments: [],
    renderUserMessageAsMarkdown: false,
  },
};
const update = (id: string) => ({
  id,
  text: `Report ${id}`,
  source: { title: "Worker", href: "cake://session/worker" },
});
const queued = (origin: AutomaticInput) => queuedAutomaticInputPart(origin, row);

it("names an opened attention item and counts, never inlines, its held reports", () => {
  const opened = { _tag: "AttentionItem", todoId: "todo", title: "Review merge fix" } as const;
  expect(queued(opened)).toMatchObject({
    text: "Needs attention: Review merge fix",
    queuedInput: { text: "Needs attention: Review merge fix", internal: "AttentionItem" },
  });
  expect(queued({ ...opened, updates: [update("a")] })).toMatchObject({
    text: "Needs attention: Review merge fix (+1 report)",
  });
  const withReports = queued({ ...opened, updates: [update("a"), update("b"), update("c")] });
  expect(withReports).toMatchObject({ text: "Needs attention: Review merge fix (+3 reports)" });
  expect(withReports).not.toHaveProperty("renderAs");
  // Delivered, the reports still show as their own attributed transcript rows.
  expect(passiveNoticeParts({ ...opened, updates: [update("a")] })).toHaveLength(1);
});

it("gives a report its own row each time the user opens its to-do", () => {
  const notice = { id: "report", text: "Result" };
  const opened = (turnId?: string) =>
    ({
      _tag: "AttentionItem",
      todoId: "todo",
      title: "Review merge fix",
      ...(turnId ? { turnId } : null),
      updates: [update("a")],
      reportNotices: [notice],
    }) as const;
  const message = { role: "user", content: "Hidden model prompt", timestamp: 1 };
  const rows = [opened("first"), opened("second"), opened(), opened()].flatMap((origin, index) =>
    partsFromMessage(
      message,
      `entry-${index}`,
      false,
      String(index),
      false,
      undefined,
      undefined,
      origin,
    ),
  );
  expect(rows).toHaveLength(12);
  expect(new Set(rows.map((part) => part.id)).size).toBe(12);
  // Elsewhere the row keeps the ID that its preview had before it was admitted.
  expect(
    passiveNoticeParts({ _tag: "UpdateBatch", notices: [notice] }).map((part) => part.id),
  ).toEqual(["passive-report"]);
});

it("shows which to-do the user opened, under the ID that the interface scrolls to", () => {
  const message = { role: "user", content: "Hidden model prompt", timestamp: 1 };
  const project = (origin: AutomaticInput) =>
    partsFromMessage(message, "entry-1", false, "1", false, undefined, undefined, origin);
  const opened = { todoId: "todo", title: "Review merge fix" };
  const row = {
    kind: "context",
    title: "You opened Needs attention",
    text: "Review merge fix",
    taskTodoId: "todo",
    openedFrom: "attention",
    openedReason: "Approve it",
  };
  const reason = "Approve it";
  expect(project({ _tag: "AttentionItem", ...opened, reason, turnId: "turn" })).toEqual([
    { ...row, id: "task-discussion-turn" },
  ]);
  expect(project({ _tag: "RecommendedTodo", ...opened, reason })).toMatchObject([
    { ...row, title: "You opened a suggested to-do", openedFrom: "recommended" },
  ]);
  expect(project({ _tag: "UpdateBatch", notices: [] })).not.toContainEqual(
    expect.objectContaining({ kind: "context" }),
  );
});

it("keeps the genuine batch path: contents when present, the generic label only when empty", () => {
  expect(queued({ _tag: "UpdateBatch", notices: [] })).toMatchObject({
    text: "Batched updates",
    queuedInput: { internal: "UpdateBatch" },
  });
  expect(queued({ _tag: "UpdateBatch", notices: [], updates: [update("a")] })).toMatchObject({
    text: "Report a",
  });
});

it("shares exact identities across pending, queued user/timer admission and consumed digest/report entries", () => {
  const digest = formatSessionDigestReminder({
    lines: [
      {
        reference: "child",
        sessionId: "child",
        title: "Child",
        status: "completed",
        summary: "Ready",
      },
    ],
    receiptIds: ["digest"],
  })!;
  const text = `${digest}\n\nReal question`;
  const origin = {
    _tag: "UserWithReminders" as const,
    text,
    userText: "Real question",
    notices: [],
    updates: [update("report")],
  };
  const queued = admittedIncomingParts(origin, text);
  expect(queued.map((part) => part.id)).toEqual(["session-digest-digest", "agent-update-report"]);
  const consumed = partsFromMessage(
    { role: "user", content: text, timestamp: 1 },
    "pi-entry",
    false,
    "entry",
    false,
    undefined,
    undefined,
    origin,
  );
  expect(consumed.filter((part) => queued.some((entry) => entry.id === part.id))).toEqual(queued);
  expect(consumed.map((part) => part.id)).toEqual([
    "session-digest-digest",
    "agent-update-report",
    "pi-entry-text",
  ]);
  const timer = { _tag: "UpdateBatch" as const, notices: [], updates: [update("report")] };
  expect(admittedIncomingParts(timer, text)).toEqual(queued);
  expect(admittedIncomingParts(undefined, text)).toEqual([]);
});

it("shows Cake's own notice above the message that carries it, and what the user wrote alone", () => {
  const notice = { id: "given-up:1", title: "Message not sent", text: "“Go on” was to be sent." };
  const text = `What happened?\n\n${passiveNoticeContext([notice])}`;
  expect(text).toContain('"from":"Cake"');
  expect(
    partsFromMessage(
      { role: "user", content: text, timestamp: 1 },
      "entry-1",
      false,
      "1",
      false,
      undefined,
      undefined,
      { _tag: "UserWithReminders", text: "What happened?", notices: [notice] },
    ),
  ).toMatchObject([
    {
      id: "passive-given-up:1",
      kind: "notice",
      title: "Message not sent",
      detail: "“Go on” was to be sent.",
    },
    { kind: "text", role: "user", text: "What happened?" },
  ]);
});
