import { expect, it } from "vitest";
import { formatTimeUntil, planResets, resetDays } from "../../src/utils/plan-resets";

const now = new Date(2026, 5, 10, 12).getTime();
const hour = 3_600_000;
const limit = (name: string, hours?: number) => ({
  name,
  usedPercent: 10,
  ...(hours === undefined ? null : { resetsAt: new Date(now + hours * hour).toISOString() }),
});

it("says how long until a reset", () => {
  const texts = [-1, 0.5, 2, 2.25, 24, 80].map((hours) => formatTimeUntil(now + hours * hour, now));
  expect(texts).toEqual([
    "now",
    "in 30 min",
    "in 2 hr",
    "in 2 hr 15 min",
    "in 1 day",
    "in 3 days 8 hr",
  ]);
});

it("starts the axis now and marks every midnight of the next seven days", () => {
  const days = resetDays(now);
  expect(days).toHaveLength(8);
  expect(days[0]).toEqual({ at: now, position: 0 });
  expect(days[1]?.position).toBeCloseTo(0.5 / 7);
});

it("joins resets at the same time, keeps far ones at the end and leaves out the rest", () => {
  const resets = planResets(
    [limit("Month", 500), limit("Week", 84), limit("Week 2", 84), limit("Past", -1), limit("None")],
    now,
    0.05,
  );
  expect(resets.map(({ position, limits }) => [position, limits.map(({ name }) => name)])).toEqual([
    [0.5, ["Week", "Week 2"]],
    [1, ["Month"]],
  ]);
});
