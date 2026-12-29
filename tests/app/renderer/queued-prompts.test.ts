/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { queuedPromptTitle, queuedPrompts } from "../../../src/renderer/lib/queued-prompts";
import { researchOrigin } from "../../fixtures/subagent-report";
import { queuePart } from "./prompt-queue-workflow-fixture";

it("attributes every typed nonhuman source without treating noneditable human inputs as agents", () => {
  type TextPart = Extract<UiPart, { kind: "text" }>;
  const internalKinds = [
    "SubagentCompletion",
    "AgentUpdate",
    "UpdateBatch",
    "WorkboardDelivery",
  ] as const;
  const internal = internalKinds.map((kind, index): TextPart => {
    const part = queuePart(index + 1, "No sender name in this text");
    return { ...part, queuedInput: { ...part.queuedInput!, internal: kind } };
  });
  const report: TextPart = { ...queuePart(5, "Report"), subagentReport: researchOrigin };
  const update: TextPart = {
    ...queuePart(6, "Update"),
    agentSource: { title: "Reviewer", href: "cake://session/reviewer" },
  };
  const routed = queuePart(7, "From Cake Chat", { agent: true });
  const cakeChat: TextPart = {
    ...routed,
    crossSession: {
      ...routed.crossSession!,
      sender: { ...routed.crossSession!.sender, kind: "cake-chat" },
    },
  };
  const human = queuePart(8, "Background subagent complete: I typed this myself");
  const command = queuePart(9, "/compact", { command: "compact" });
  const extension = { ...queuePart(10, "Unattributed extension input"), queuedInput: undefined };
  const opened = queuePart(11, "Needs attention: Review");
  const attention: TextPart = {
    ...opened,
    queuedInput: { ...opened.queuedInput!, internal: "AttentionItem" },
  };
  const recommended = queuePart(12, "Recommended next: Review");
  const recommendation: TextPart = {
    ...recommended,
    queuedInput: { ...recommended.queuedInput!, internal: "RecommendedTodo" },
  };
  const schedule = (index: number, createdBySessionId: string): TextPart => ({
    ...queuePart(index, "Scheduled"),
    scheduled: {
      version: 1,
      id: "10000000-0000-4000-8000-000000000001",
      createdAt: "2026-01-01T00:00:00Z",
      sendAt: "2026-01-02T00:00:00Z",
      createdBySessionId,
    },
  });
  const rows = queuedPrompts(
    [
      ...internal,
      report,
      update,
      cakeChat,
      schedule(13, "another-session"),
      human,
      command,
      extension,
      attention,
      recommendation,
      schedule(14, "this-chat"),
    ],
    "this-chat",
  );
  // What the user sent, opened, clicked or scheduled stays in the queue.
  expect(rows.map((row) => row.incoming)).toEqual([
    ...Array<boolean>(8).fill(true),
    ...Array<boolean>(6).fill(false),
  ]);
  expect(rows.map((row) => row.provenance)).toEqual([
    "agent",
    "agent",
    "automatic",
    "automatic",
    "agent",
    "agent",
    "agent",
    "agent",
    undefined,
    undefined,
    undefined,
    "attention",
    "automatic",
    undefined,
  ]);
});

it("shares queue identity, payload and editability rules across conversation owners", () => {
  const human = queuePart(1, "**First**", { markdown: true });
  const steering = queuePart(2, "Steer", { lane: "steering" });
  const agent = queuePart(3, "Agent", { agent: true });
  const command = queuePart(4, "/compact", { command: "compact" });
  const untracked = { ...queuePart(5, "Extension"), queuedInput: undefined };
  const scheduled = {
    ...queuePart(6, "Scheduled"),
    scheduled: {
      version: 1 as const,
      id: "10000000-0000-4000-8000-000000000001",
      createdAt: "2026-01-01T00:00:00Z",
      sendAt: "2026-01-02T00:00:00Z",
    },
  };
  const report = { ...queuePart(7, "Report"), subagentReport: researchOrigin };
  const settled = { ...queuePart(8, "Settled"), deliveryState: undefined };
  const rows = queuedPrompts(
    [human, steering, agent, command, untracked, scheduled, report, settled],
    "this-chat",
  );
  expect(rows.map((row) => [row.id, row.state, row.editable])).toEqual([
    ["queued-1", "queued", true],
    ["queued-2", "steering", true],
    ["queued-3", "queued", false],
    ["queued-4", "queued", false],
    ["queued-5", "queued", false],
    ["queued-6", "queued", false],
    ["queued-7", "queued", false],
  ]);
  // A worker report waits in the same queue as everything else, marked as Cake-admitted.
  expect(rows.map((row) => row.automatic)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
    true,
  ]);
  expect(rows[0]).toMatchObject({
    text: "**First**",
    itemId: human.queuedInput!.itemId,
    renderUserMessageAsMarkdown: true,
    attachments: [],
  });
  expect(rows.map((row) => row.provenance)).toEqual([
    undefined,
    undefined,
    "agent",
    undefined,
    undefined,
    undefined,
    "agent",
  ]);
  expect(rows[2]!.source).toEqual(agent.crossSession);
  expect(rows[3]!.command).toBe("compact");
  expect(rows[5]!.scheduled).toEqual(scheduled.scheduled);
});

it("labels a queued worker result by its title and outcome, not its session UUID", () => {
  const sessionId = "5c8a1e3b-7f2d-4b6e-9c0a-3d1f5e7b9a21";
  const routed = queuePart(1, `Session ${sessionId} — result\n\nAll checks   passed.`, {
    agent: true,
  });
  const sender = { ...routed.crossSession!.sender, sessionId };
  const titled = { ...routed.crossSession!, sender: { ...sender, title: "Get main fully green" } };
  const [entry] = queuedPrompts([{ ...routed, crossSession: titled }], "this-chat");
  expect(queuedPromptTitle(entry!).label).toBe("Get main fully green — result: All checks passed.");
  const untitled = {
    ...routed.crossSession!,
    sender: { ...sender, title: `Session ${sessionId}` },
  };
  const [fallback] = queuedPrompts([{ ...routed, crossSession: untitled }], "this-chat");
  expect(queuedPromptTitle(fallback!).label).toBe("Session 5e7b9a21 — result: All checks passed.");
  // Anything that is not Cake's own report line stays exactly as sent.
  const [plain] = queuedPrompts(
    [queuePart(2, `Session ${sessionId} — result\n\nMine`)],
    "this-chat",
  );
  expect(queuedPromptTitle(plain!).label).toBe(`Session ${sessionId} — result\n\nMine`);
});

it("leaves answer tags out of a waiting agent message, but not out of the user's own", () => {
  const text = "Is it done? <cake-action>Close the to-do</cake-action>";
  const update: Extract<UiPart, { kind: "text" }> = {
    ...queuePart(1, text),
    agentSource: { title: "Reviewer", href: "cake://session/reviewer" },
  };
  const rows = queuedPrompts(
    [update, queuePart(2, text, { agent: true }), queuePart(3, text)],
    "a",
  );
  expect(rows.map((row) => queuedPromptTitle(row).label)).toEqual([
    "Is it done?",
    "Is it done?",
    text,
  ]);
});
