import { expect, it, vi } from "vitest";
import type { SessionCard } from "../../../../src/contracts/conversations/session-card";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import {
  cardOriginal,
  cardPointers,
  cardsThrough,
  indexCards,
  inputCard,
  withCards,
} from "../../../../src/services/integrations/cards";
import { formatSessionDigestReminder } from "../../../../src/contracts/cake-chats/session-digest-reminder";
import {
  encodeCrossSessionMessage,
  formatCrossSessionReportText,
} from "../../../../src/contracts/conversations/cross-session-message";
import type { PendingReport } from "../../../../src/contracts/conversations/pending-report";
import { addReferenceNotifications } from "../../../../src/contracts/conversations/reference-notification";
import { updateBatchReminder } from "../../../../src/contracts/conversations/update-batch";
import { researchOrigin } from "../../../fixtures/subagent-report";

type TextPart = Extract<UiPart, { kind: "text" }>;
const artifact = (callId: string, revision = 1): SessionCard => ({
  kind: "artifact",
  callId,
  pointer: {
    protocol: "cake.artifact/v1",
    lineageId: "chart",
    revision,
    kind: "html",
    digest: "a".repeat(64),
    stableRef: "cake://artifact/chart",
    exactRef: `cake://artifact/chart@r${revision}`,
  },
});
const row = (id: string, nested: string[] = []): UiPart => ({
  kind: "tool",
  id,
  name: "agent",
  input: "{}",
  state: "running",
  ...(nested.length
    ? {
        nestedCalls: {
          calls: nested.map((call) => ({
            id: call,
            name: "cake",
            input: "{}",
            state: "success" as const,
            outputAvailability: "live" as const,
          })),
        },
      }
    : null),
});

it("gives a card published inside a nested call its own row after the parent", () => {
  const parent = row("parent", ["plain", "published"]);
  expect(withCards(parent, indexCards([artifact("published")]), "session")).toEqual([
    parent,
    {
      kind: "tool",
      id: "published",
      name: "cake",
      input: "{}",
      state: "success",
      artifactId: "chart",
      artifactRevision: 1,
    },
  ]);
});

it("never puts a card on text or on another call", () => {
  const cards = indexCards([artifact("call")]);
  const text: UiPart = { kind: "text", id: "call", role: "user", text: "Hi", status: "complete" };
  expect(withCards(text, cards, "session")).toEqual([text]);
  expect(withCards(row("other"), cards, "session")).toEqual([row("other")]);
});

const message = (turnId: string, text: string): UiPart => ({
  kind: "text",
  id: `${turnId}-text`,
  entryId: turnId,
  turnId,
  role: "user",
  text,
  status: "complete",
});
const report = (turnId: string) =>
  inputCard({
    turnId,
    text: "Report",
    internal: { _tag: "SubagentCompletion", details: researchOrigin },
  })!;

it("names the source of a message only on the user row of its own turn", () => {
  const cards = indexCards([report("turn-1")]);
  const shown = (part: UiPart) => withCards(part, cards, "session");
  const row1 = message("turn-1", "Report");
  expect(shown(row1)).toEqual([{ ...row1, renderAs: "markdown", subagentReport: researchOrigin }]);
  const { turnId: _turnId, ...unnamed } = message("turn-1", "Report") as TextPart;
  for (const other of [
    message("turn-2", "Report"),
    unnamed,
    { ...row1, role: "assistant" } as TextPart,
    row("turn-1"),
    row("input:turn-1"),
  ])
    expect(shown(other)).toEqual([other]);
});

it("shows only an agent's own words from the message that carried them", () => {
  const text = "Message from subagent:\n\nHalfway.\n\nReply through its handle.";
  const source = { title: "Review", href: "cake://subagent/chat/worker" };
  const card = inputCard({
    turnId: "turn-1",
    text,
    internal: { _tag: "AgentUpdate", update: { id: "progress", text: "Halfway.", source } },
  })!;
  const row = message("turn-1", text);
  expect(withCards(row, indexCards([card]), "session")).toEqual([
    { ...row, text: "Halfway.", renderAs: "markdown", agentSource: source },
  ]);
  // The words stay in the integration's transcript.
  expect(JSON.stringify(card)).not.toContain("Halfway");
});

it("records no source for what the user sent", () => {
  const sent = { turnId: "turn-1", text: "Background subagent complete: Review" };
  expect(inputCard(sent)).toBeUndefined();
  expect(
    inputCard({ ...sent, internal: { _tag: "UserWithReminders", text: sent.text, notices: [] } }),
  ).toBeUndefined();
});

it("keeps what the user said before Cake cleaned up the message", () => {
  const original = {
    text: "turn on the merge cube",
    comments: [{ comment: "Too small.", original: "um too small" }],
  };
  const text = "Turn on the merge queue.";
  const card = inputCard({
    turnId: "turn-1",
    text,
    internal: { _tag: "UserWithReminders", text, notices: [], original },
  })!;
  const cards = indexCards([card]);
  const sent = message("turn-1", text);
  expect(withCards(sent, cards, "session")).toEqual([{ ...sent, original }]);
  expect(cardOriginal(cards, "turn-1")).toEqual(original);
  const other = message("turn-2", text);
  expect(withCards(other, cards, "session")).toEqual([other]);
  expect(cardOriginal(cards, "turn-2")).toBeUndefined();
});

const answer = (id: string): UiPart => ({
  kind: "text",
  id: `part-${id}`,
  entryId: id,
  role: "assistant",
  text: id,
  status: "complete",
});
/** Three pages, newest first, as an integration with long histories returns them. */
const newest = { parts: [row("third"), answer("answer-3")], cursor: "2" };
const pages: Record<string, { parts: UiPart[]; cursor?: string }> = {
  "2": { parts: [row("second"), answer("answer-2")], cursor: "1" },
  "1": { parts: [row("first"), answer("answer-1")] },
};
const older = vi.fn(async (cursor: string) => pages[cursor]!);
const cards = indexCards([artifact("first"), artifact("second", 2), artifact("third", 3)]);
const inherited = async (...input: Parameters<typeof cardsThrough>) =>
  (await cardsThrough(...input)).map((card) => card.callId);

it("inherits only cards shown up to the forked message, however far back it is", async () => {
  older.mockClear();
  expect(await inherited(cards, "answer-3", newest, older)).toEqual(["first", "second", "third"]);
  expect(older).not.toHaveBeenCalled();
  expect(await inherited(cards, "answer-2", newest, older)).toEqual(["first", "second"]);
  expect(older.mock.calls).toEqual([["2"]]);
  expect(await inherited(cards, "answer-1", newest, older)).toEqual(["first"]);
});

it("inherits the sources of messages up to the forked one", async () => {
  const page = {
    parts: [message("turn-1", "Report"), answer("answer-1"), message("turn-2", "Report")],
  };
  const both = indexCards([report("turn-1"), report("turn-2")]);
  expect(await inherited(both, "answer-1", page)).toEqual(["input:turn-1"]);
});

it("inherits nothing when the forked message cannot be placed", async () => {
  expect(await inherited(cards, "answer-1", newest)).toEqual([]);
  expect(await inherited(cards, "unknown", newest, older)).toEqual([]);
  expect(await inherited(cards, "answer-1", undefined, older)).toEqual([]);
  // A cursor that leads back to itself must not hang the fork.
  expect(await inherited(cards, "answer-1", newest, async () => newest)).toEqual([]);
});

it("links the newest inherited revision of each artifact", () => {
  expect(
    cardPointers([artifact("first"), artifact("second", 2)]).map((pointer) => pointer.revision),
  ).toEqual([2]);
});

it("shows a batch as the reports in it, so a blocked one can be told apart", () => {
  const sender = { sessionId: "worker", title: "Build fix", kind: "project-session" as const };
  const crossSession = {
    version: 1 as const,
    messageId: "10000000-0000-4000-8000-000000000001",
    threadId: "20000000-0000-4000-8000-000000000001",
    replyToMessageId: "30000000-0000-4000-8000-000000000001",
    sequence: 1,
    expectsResponse: false,
    sender,
  };
  const blocked = formatCrossSessionReportText("worker", "blocked", "Which key?\nPick one.");
  const recipientSessionId = "chat";
  const reports: PendingReport[] = [
    {
      id: "session-report",
      recipientSessionId,
      text: encodeCrossSessionMessage(blocked, crossSession),
    },
    {
      id: "worker-report",
      recipientSessionId,
      text: "Use Godot.",
      source: {
        kind: "subagent",
        handleId: researchOrigin.handleId,
        sessionId: "private",
        task: researchOrigin.task,
        status: "complete",
      },
    },
  ];
  const digest = formatSessionDigestReminder({
    lines: [
      { reference: "a", sessionId: "a", title: "Docs", status: "completed", summary: "Done" },
    ],
    receiptIds: ["receipt"],
  })!;
  const source = { title: "Compare engines", href: "cake://subagent/chat/worker" };
  const text = addReferenceNotifications(`${digest}\n\n${updateBatchReminder}`, reports);
  const card = inputCard({
    turnId: "batch",
    text,
    internal: {
      _tag: "UpdateBatch",
      notices: [],
      reportNotices: [{ id: "session-report", text: blocked, crossSession }],
      updates: [{ id: "worker-report", text: "Use Godot.", source }],
    },
  })!;
  // The record says where the reports are, not what they say.
  expect(JSON.stringify(card)).not.toMatch(/Which key|Use Godot/);
  const rows = withCards(message("batch", text), indexCards([card]), "chat");
  expect(rows).toEqual([
    expect.objectContaining({ kind: "context", title: "Cake · session updates" }),
    expect.objectContaining({
      id: "agent-update-worker-report",
      text: "Use Godot.",
      agentSource: source,
    }),
    expect.objectContaining({
      id: "passive-session-report",
      text: blocked,
      crossSession: expect.objectContaining({ sender }),
    }),
  ]);
});

it("marks the row of a call that shows a background result", () => {
  const cards = indexCards([{ kind: "show-result", callId: "show" }]);
  expect(withCards(row("show"), cards, "chat")).toEqual([
    { ...row("show"), command: "messages.show-result" },
  ]);
});
