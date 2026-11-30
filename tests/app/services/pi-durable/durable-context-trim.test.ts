import type { ContextView, EntryRecord } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-durable-ai";
import {
  estimateContextTokens,
  estimateMessageTokens,
} from "@earendil-works/pi-durable-ai/utils/estimate";
import { expect, it } from "vitest";
import { planContextTrim } from "../../../../src/services/pi-durable/durable-context-trim";
import { durableAnswer } from "../../../fixtures/durable-chat";

type View = {
  head: ContextView["head"];
  entries: EntryRecord[];
  contributions: Message[][];
  messages: Message[];
};

const system: Message = {
  role: "system",
  content: "",
  sections: { instructions: "Always use worktrees. ".repeat(20) },
  timestamp: 0,
} as Message;

function view(turns: readonly { user: number; tool: number; answer: number }[]): View {
  const contributions: Message[][] = [[system]];
  turns.forEach((turn, i) => {
    contributions.push([{ role: "user", content: `U${i} ${"u".repeat(turn.user)}`, timestamp: i }]);
    if (turn.tool > 0) {
      contributions.push([
        durableAnswer("", [{ type: "toolCall", id: `c${i}`, name: "read", arguments: { i } }]),
      ]);
      contributions.push([
        {
          role: "toolResult",
          toolCallId: `c${i}`,
          toolName: "read",
          content: [{ type: "text", text: "t".repeat(turn.tool) }],
          isError: false,
          timestamp: i,
        },
      ]);
    }
    contributions.push([durableAnswer(`A${i} ${"a".repeat(turn.answer)}`)]);
  });
  // SAFETY: the planner reads only entry ids from records.
  const entries = contributions.map((_, id) => ({ id }) as unknown as EntryRecord);
  return { head: undefined, entries, contributions, messages: contributions.flat() };
}

// Deterministic pseudo-random sizes: the property must hold for any history shape.
function* sizes(seed: number) {
  let x = seed;
  for (;;) {
    x = (x * 1_103_515_245 + 12_345) % 2 ** 31;
    yield x;
  }
}

it("always plans a trimmed head under the limit that ends with the pending user input", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const random = sizes(seed);
    const next = (max: number) => random.next().value! % max;
    const turns = Array.from({ length: 2 + next(12) }, () => ({
      user: next(6_000),
      tool: next(3) === 0 ? 0 : next(20_000),
      answer: next(4_000),
    }));
    const source = view(turns);
    // Drop the final answer: a paused turn resumes on its user input.
    source.contributions.pop();
    source.entries.pop();
    source.messages.pop();
    const total = estimateContextTokens(source.messages).tokens;
    const limit = Math.max(400, Math.floor(total * (0.1 + next(80) / 100)));
    const plan = planContextTrim(source, limit, {
      endWithUser: true,
      beforeTokens: total,
      now: 1,
    });
    if (plan.kind === "system-too-large" || plan.kind === "message-too-large") {
      const latest = source.messages.findLast((message) => message.role === "user")!;
      expect(estimateMessageTokens(system) + estimateMessageTokens(latest)).toBeGreaterThan(
        limit * 0.5,
      );
      continue;
    }
    const tokens = estimateContextTokens(plan.messages).tokens;
    expect(tokens, `seed ${seed}`).toBe(plan.afterTokens);
    expect(tokens, `seed ${seed}`).toBeLessThan(limit);
    expect(plan.messages[0]).toEqual(system);
    expect(plan.messages.at(-1)?.role).toBe("user");
    expect(plan.messages.at(-1)?.content).toMatch(new RegExp(`^U${turns.length - 1} `));
    expect(plan.messages.some((message) => message.role === "toolResult")).toBe(false);
    expect(plan.trim.dropped > 0).toBe(plan.kind === "prune-drop");
    if (plan.kind === "prune-drop") {
      expect(plan.trim.throughEntryId).toBeGreaterThanOrEqual(0);
      // Aim for room to continue; only the newest turn may exceed that target.
      if (tokens > Math.floor(limit * 0.75))
        expect(plan.messages.filter((message) => message.role !== "system")).toHaveLength(2);
    }
  }
});

it("names a system prompt or a single message that alone exceeds the limit", () => {
  const source = view([{ user: 50, tool: 0, answer: 50 }]);
  const systemTokens = estimateMessageTokens(system);
  expect(
    planContextTrim(source, systemTokens, { endWithUser: false, beforeTokens: 0, now: 1 }),
  ).toEqual({ kind: "system-too-large", systemTokens });
  const huge = view([
    { user: 50, tool: 0, answer: 50 },
    { user: 40_000, tool: 0, answer: 0 },
  ]);
  huge.contributions.pop();
  huge.entries.pop();
  huge.messages.pop();
  const plan = planContextTrim(huge, systemTokens + 2_000, {
    endWithUser: true,
    beforeTokens: 0,
    now: 1,
  });
  expect(plan).toMatchObject({ kind: "message-too-large" });
  expect(plan.kind === "message-too-large" && plan.messageTokens).toBeGreaterThan(10_000);
});
