import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { transcriptUsage } from "../../src/services/integrations/transcriptUsage";
import {
  claudeLine,
  claudePrompt,
  type ClaudeUse,
  transcriptText,
  writeClaudeLines,
} from "../fixtures/token-usage";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-messages-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const now = Date.now();
const at = (minute: number) => new Date(now - 600 * 60_000 + minute * 60_000).toISOString();
const session = { id: "native", cwd: "/shop" };
const step = (id: string, minute: number, use: ClaudeUse, model?: string) =>
  claudeLine(session, { id, at: at(minute), ...(model ? { model } : null) }, use);
const signal = new AbortController().signal;
// $1 for a million tokens of any kind.
const price = { input: 1, cacheRead: 1, output: 1 };

async function claudeMessages(lines: readonly object[], since = 0) {
  await writeClaudeLines(join(root, "shop", "native.jsonl"), lines);
  const rows = await transcriptUsage(
    {
      format: "claude",
      root,
      sessions: { native: "cake" },
      prices: {
        models: { "claude-opus-5-6": price, "claude-sonnet-5-6": price },
        shortWrite: 1,
        longWrite: 1,
        fast: 1,
        usOnly: 1,
        webSearch: 1,
      },
      since,
      until: now,
    },
    signal,
  );
  expect(JSON.stringify(rows)).not.toContain(transcriptText);
  return rows.flatMap(({ messages }) => messages ?? []);
}
const shape = (messages: Awaited<ReturnType<typeof claudeMessages>>) =>
  messages.map(({ context, steps, exception }) => [context, steps, exception]);

it("starts a Claude message only at what someone sent", async () => {
  const kept = { cacheRead: 100_000, output: 10 };
  const result = [{ type: "tool_result", tool_use_id: "call", content: "Done" }];
  const context = (text: string) => [
    { type: "text", text: `<cake_context>\n${text}\n</cake_context>` },
  ];
  const messages = await claudeMessages([
    claudePrompt(at(0)),
    step("s1", 0, { longWrite: 100_000 }),
    claudePrompt(at(1)),
    step("s2", 1, { ...kept, output: 1 }),
    // The same response again, with more of its output.
    step("s2", 1, kept),
    claudePrompt(at(2), undefined, result),
    claudePrompt(at(2), { isMeta: true }),
    claudePrompt(at(2), { origin: { kind: "task-notification" } }),
    claudePrompt(at(2), { interruptedByCancel: true }),
    claudePrompt(at(2), undefined, "<local-command-stdout>Ok</local-command-stdout>"),
    claudePrompt(at(2), undefined, "[Request interrupted by user]"),
    claudePrompt(at(2), undefined, context("Go on.")),
    {
      type: "attachment",
      timestamp: at(2),
      attachment: { type: "queued_command", prompt: "And this" },
    },
    step("s3", 2, kept),
    // Only an attachment, and a message from another agent.
    claudePrompt(at(3), undefined, context("\n<cake-file-attachment>{}</cake-file-attachment>")),
    step("s4", 3, kept),
    claudePrompt(at(4), undefined, "<cake-session-message>{}</cake-session-message>"),
    step("s5", 4, kept),
  ]);
  expect(shape(messages)).toEqual([
    [100_000, 1, "first"],
    [100_000, 2, undefined],
    [100_000, 1, undefined],
    [100_000, 1, undefined],
  ]);
  expect(messages[1]).toMatchObject({
    costUsd: 0.20002,
    costs: { input: 0, cacheWrite: 0, cacheRead: 0.2, output: 0.00002 },
  });
});

it("tells an expired cache from new text, a compaction and another model", async () => {
  const messages = await claudeMessages([
    claudePrompt(at(0)),
    step("s1", 0, { longWrite: 100_000 }),
    // Within the hour that its cache lasts, whatever the reason.
    claudePrompt(at(50)),
    step("s2", 50, { longWrite: 100_000 }),
    claudePrompt(at(120)),
    step("expired", 120, { cacheRead: 10_000, longWrite: 92_000 }),
    // Everything before is still there. Most of the context is new.
    claudePrompt(at(200)),
    step("grown", 200, { cacheRead: 102_000, longWrite: 150_000 }),
    claudePrompt(at(280), { isCompactSummary: true }),
    claudePrompt(at(280)),
    step("compacted", 280, { longWrite: 230_000 }),
    // Shorter without a note about it.
    claudePrompt(at(350)),
    step("shorter", 350, { longWrite: 90_000 }),
    claudePrompt(at(420)),
    step("switched", 420, { longWrite: 90_000 }, "claude-sonnet-5-6"),
    // In the middle of a message, and with a cache of five minutes.
    claudePrompt(at(421)),
    step("short", 421, { cacheRead: 90_000, shortWrite: 1_000 }, "claude-sonnet-5-6"),
    step("waited", 430, { shortWrite: 91_000 }, "claude-sonnet-5-6"),
  ]);
  expect(shape(messages)).toEqual([
    [100_000, 1, "first"],
    [100_000, 1, undefined],
    [102_000, 1, "expired-cache"],
    [252_000, 1, undefined],
    [230_000, 1, undefined],
    [90_000, 1, undefined],
    [90_000, 1, undefined],
    [91_000, 2, "expired-cache"],
  ]);
});

it("leaves out a message from before the period and knows what came before", async () => {
  const lines = [
    claudePrompt(at(0)),
    step("s1", 0, { longWrite: 100_000 }),
    step("s2", 20, { cacheRead: 100_000 }),
    claudePrompt(at(100)),
    step("s3", 100, { longWrite: 100_000 }),
  ];
  expect(shape(await claudeMessages(lines, Date.parse(at(10))))).toEqual([
    [100_000, 1, "expired-cache"],
  ]);
});

it("reads messages, steering, pruning and expired caches from Pi", async () => {
  const entry = (minute: number, fields: object) => ({
    id: `e${minute}`,
    timestamp: at(minute),
    ...fields,
  });
  const user = (minute: number) =>
    entry(minute, { type: "message", message: { role: "user", content: transcriptText } });
  const reply = (minute: number, cacheRead: number, input: number, stopReason = "stop") =>
    entry(minute, {
      type: "message",
      message: {
        role: "assistant",
        provider: "openai-codex",
        model: "gpt-fixture",
        stopReason,
        responseId: `r${minute}`,
        usage: {
          input,
          cacheRead,
          cacheWrite: 0,
          output: 0,
          cost: { input: 0.1, cacheRead: 0.2, cacheWrite: 0, output: 0, total: 0.3 },
        },
      },
    });
  await writeClaudeLines(join(root, "2026_pi.jsonl"), [
    { type: "session", id: "pi", timestamp: at(0), cwd: "/shop" },
    user(1),
    // Failed, so this is no step.
    reply(2, 0, 0, "error"),
    reply(3, 0, 60_000),
    user(4),
    reply(5, 60_000, 0, "toolUse"),
    entry(6, { type: "message", message: { role: "toolResult" } }),
    // Sent during the reply.
    user(7),
    reply(8, 60_000, 0),
    user(60),
    reply(61, 0, 60_000),
    entry(119, { type: "custom", customType: "cake.tool-compact/v1" }),
    user(120),
    reply(121, 0, 58_000),
    entry(130, { type: "custom_message", customType: "cake.message-board" }),
    reply(131, 58_000, 0),
  ]);
  const rows = await transcriptUsage(
    { format: "pi", roots: [{ path: root }], since: 0, until: now },
    signal,
  );
  const messages = rows.flatMap(({ messages }) => messages ?? []);
  expect(shape(messages)).toEqual([
    [60_000, 1, "first"],
    [60_000, 2, undefined],
    [60_000, 1, "expired-cache"],
    [58_000, 2, undefined],
  ]);
  expect(messages[1]).toMatchObject({ costUsd: 0.6, costs: { input: 0.2, cacheRead: 0.4 } });
});
