import { expect, it } from "vitest";
import type { MessageUsage } from "../../src/contracts/models/token-usage";
import { messageCosts } from "../../src/utils/message-costs";

const message = (context: number, costUsd: number, more?: Partial<MessageUsage>): MessageUsage => ({
  context,
  steps: 2,
  costUsd,
  costs: { input: 0, cacheWrite: costUsd / 4, cacheRead: costUsd / 2, output: costUsd / 4 },
  ...more,
});
const costsOf = (messages: readonly MessageUsage[]) =>
  messageCosts([
    {
      sessionId: "s",
      project: "p",
      kind: "my-session",
      model: "m",
      tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
      messages,
    },
  ]);

it("puts each message in the range of its context, and keeps empty ranges", () => {
  const { ranges } = costsOf(
    [0, 49_999, 50_000, 199_999, 400_000, 900_000].map((context) => message(context, 1)),
  );
  expect(ranges.map(({ from, to, costs }) => [from, to, costs?.messages])).toEqual([
    [0, 50_000, 2],
    [50_000, 100_000, 1],
    [100_000, 200_000, 1],
    [200_000, 400_000, undefined],
    [400_000, undefined, 2],
  ]);
});

it("keeps first messages and expired caches out of the typical cost", () => {
  const costs = costsOf([
    ...Array.from({ length: 11 }, (_, index) => message(60_000, index, { steps: index + 1 })),
    message(60_000, 100, { exception: "first" }),
    message(60_000, 200, { exception: "expired-cache" }),
    message(60_000, 300, { exception: "expired-cache" }),
  ]);
  expect(costs.total).toEqual({
    messages: 11,
    typicalUsd: 5,
    averageUsd: 5,
    highUsd: 9,
    typicalSteps: 6,
  });
  expect(costs.first).toMatchObject({ messages: 1, typicalUsd: 100 });
  expect(costs.expiredCache).toMatchObject({ messages: 2, typicalUsd: 250 });
});

it("splits the average cost, with a rest that is no tokens", () => {
  const { parts } = costsOf([
    message(1, 1, { costs: { input: 0, cacheWrite: 0.3, cacheRead: 0.5, output: 0.1 } }),
  ]);
  expect(parts.map(({ part, average }) => [part, Number(average?.share.toFixed(2))])).toEqual([
    ["cacheRead", 0.5],
    ["cacheWrite", 0.3],
    ["output", 0.1],
    ["input", 0],
    ["other", 0.1],
  ]);
});

it("names the same ranges and parts before there are messages, without numbers", () => {
  const { total, parts, ranges } = costsOf([]);
  expect(total).toBeUndefined();
  expect(parts).toEqual([
    { part: "cacheRead" },
    { part: "cacheWrite" },
    { part: "output" },
    { part: "input" },
  ]);
  expect(ranges).toHaveLength(5);
  expect(ranges.every(({ costs }) => costs === undefined)).toBe(true);
});
