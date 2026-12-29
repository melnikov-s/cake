import { expect, it } from "vitest";
import type { TokenUsageCell } from "../../src/contracts/models/token-usage";
import { axisStep, tokenUsageSeries } from "../../src/utils/token-usage-series";

it("groups by calendar date and clock hour without spreading undated or unpriced usage", () => {
  const start = new Date(2026, 2, 7, 10).getTime();
  const end = new Date(2026, 2, 10, 10).getTime();
  const cell: TokenUsageCell = {
    sessionId: "one",
    project: "shop",
    kind: "my-session",
    model: "model",
    tokens: { input: 10, output: 5, cacheRead: 3, cacheWrite: 2 },
  };
  const { days, hours, undated } = tokenUsageSeries(
    [
      { ...cell, at: start, costUsd: 1 },
      { ...cell, at: new Date(2026, 2, 9, 10).getTime() },
      { ...cell, at: end - 1, costUsd: 2 },
      cell,
      { ...cell, at: end },
    ],
    start,
    end,
  );
  expect(days.map((day) => day.tokens)).toEqual([20, 0, 20, 20]);
  expect(hours[10]).toEqual({ key: 10, tokens: 40, cost: 1, unpriced: 20 });
  expect(hours[9]?.cost).toBe(2);
  expect(undated).toBe(40);
});

it("rounds the axis so that four steps always reach the peak", () => {
  expect([133.95, 59.53, 160, 4, 0.3, 7].map((peak) => axisStep(peak))).toEqual([
    40, 15, 40, 1, 0.08, 2,
  ]);
  expect(axisStep(0)).toBe(0);
  expect(axisStep(2, 1)).toBe(1);
});
