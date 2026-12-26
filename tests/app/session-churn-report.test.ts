import { expect, it } from "vitest";
import {
  compareChurn,
  summarizeChurn,
  type ChurnRun,
  type MemorySample,
} from "../../scripts/performance/session-churn";

const MiB = 1024 ** 2;
const memory = (rendererMiB: number): MemorySample => ({
  mainHeapUsedBytes: 10 * MiB,
  rendererHeapUsedBytes: rendererMiB * MiB,
  processes: [
    { pid: 10, role: "main", workingSetBytes: 200 * MiB },
    { pid: 11, role: "renderer", workingSetBytes: (100 + rendererMiB) * MiB },
  ],
});

// Known costs and retention, not product budgets. The warm-up is deliberately much slower.
function run(timingOffset = 0, idles = [50, 70, 70, 70]): ChurnRun {
  return {
    initialIdle: memory(5),
    distinct: [
      { visited: 1, rendererHeapUsedBytes: 40 * MiB },
      { visited: 2, rendererHeapUsedBytes: 43 * MiB },
    ],
    laps: idles.map((idle, i) => ({
      visits: [1, 0].map((destination, j) => ({
        destination,
        switchMs: timingOffset + (i === 0 ? 900 : 10 * i) + j,
        inputMs: i === 0 ? 100 : 3,
        memory: memory(120),
      })),
      idle: memory(idle),
    })),
  };
}

it("retains chronological laps but excludes warm-up from pooled switch and input latency", () => {
  const result = summarizeChurn(run(), 2, 3);
  expect(result.latency).toEqual({
    switchMs: { count: 6, median: 20.5, p95: 31 },
    inputMs: { count: 6, median: 3, p95: 3 },
  });
  expect(
    result.laps.map((lap) => [lap.warmup, lap.switchesSinceStart, lap.latency.switchMs.p95]),
  ).toEqual([
    [true, 2, 901],
    [false, 4, 11],
    [false, 6, 21],
    [false, 8, 31],
  ]);
});

it("separates transient peak, idle plateau and post-warm-up growth without adding shared working sets", () => {
  const raw = run();
  raw.laps[0]!.visits[0]!.memory.processes.push({
    pid: 99,
    role: "GPU",
    workingSetBytes: 512 * MiB,
  });
  const result = summarizeChurn(raw, 2, 3);
  expect(result.memory).toContainEqual({
    metric: "rendererHeap",
    observedPeakMiB: 120,
    finalIdleMiB: 70,
    idleMiBPer100Switches: 300,
  });
  expect(result.memory).toContainEqual({
    metric: "mainWorkingSet",
    observedPeakMiB: 200,
    finalIdleMiB: 200,
    idleMiBPer100Switches: 0,
  });
  expect(result.processes).toContainEqual({
    pid: 99,
    role: "GPU",
    observedPeakMiB: 512,
    finalIdleMiB: null,
  });
  const plateau = summarizeChurn(run(0, [70, 70, 70]), 2, 2);
  expect(plateau.memory.find((m) => m.metric === "rendererHeap")!.idleMiBPer100Switches).toBe(0);
  const falling = summarizeChurn(run(0, [70, 68, 66]), 2, 2);
  expect(falling.memory.find((m) => m.metric === "rendererHeap")!.idleMiBPer100Switches).toBe(-100);
});

it("refuses truncated circuits, stale destinations, replaced renderers and missing measurements", () => {
  const raw = run();
  expect(() => summarizeChurn(raw, 2, 4)).toThrow(/every requested/);
  raw.laps[0]!.visits[0]!.destination = 0;
  expect(() => summarizeChurn(raw, 2, 3)).toThrow(/out-of-order/);
  raw.laps[0]!.visits[0]!.destination = 1;
  raw.laps[3]!.idle.processes[1]!.pid = 22;
  expect(() => summarizeChurn(raw, 2, 3)).toThrow(/replaced renderer/);
  raw.laps[3]!.idle.processes.pop();
  expect(() => summarizeChurn(raw, 2, 3)).toThrow(/renderer process/);
  const corrupt = run();
  corrupt.laps[1]!.visits[0]!.memory.mainHeapUsedBytes = NaN;
  expect(() => summarizeChurn(corrupt, 2, 3)).toThrow(/heap measurement/);
  corrupt.laps[1]!.visits[0]!.memory = memory(0);
  corrupt.laps[1]!.visits[0]!.switchMs = Infinity;
  expect(() => summarizeChurn(corrupt, 2, 3)).toThrow(/finite/);
});

it("reports what each distinct session adds during warm-up, and whether it still grows later", () => {
  const raw = run(0, [70, 70, 70, 70]);
  const [lap] = raw.laps;
  const sessions = 8;
  const visits = Array.from({ length: sessions }, (_, i) => ({
    ...lap!.visits[0]!,
    destination: (i + 1) % sessions,
  }));
  raw.laps = raw.laps.map(({ idle }) => ({ visits, idle }));
  const heapAt = (heap: (visited: number) => number) => {
    raw.distinct = [1, 2, 4, 6, 8].map((visited) => ({
      visited,
      rendererHeapUsedBytes: heap(visited) * MiB,
    }));
    return summarizeChurn(raw, sessions, 3);
  };
  const leaking = heapAt((visited) => 40 + 3 * visited);
  expect(leaking.distinct.MiBPerSession).toBeCloseTo(3);
  expect(leaking.distinct.laterMiBPerSession).toBeCloseTo(3);
  // The laps revisit the same sessions, so they show no growth at all.
  expect(leaking.memory.find((m) => m.metric === "rendererHeap")!.idleMiBPer100Switches).toBe(0);

  const limited = heapAt((visited) => 40 + 3 * Math.min(visited, 4));
  expect(limited.distinct.laterMiBPerSession).toBe(0);
  expect(
    compareChurn([leaking, leaking], [limited, limited]).find(
      (row) => row.metric === "rendererHeap.laterMiBPerDistinctSession",
    ),
  ).toMatchObject({ reading: "lower" });

  raw.distinct.pop();
  expect(() => summarizeChurn(raw, sessions, 3)).toThrow(/distinct-session checkpoints/);
});

it("shows independent speed and retention changes, and calls deltas inside repeat spread inconclusive", () => {
  const summary = (offset: number, idles = [40, 40, 40]) =>
    summarizeChurn(run(offset, idles), 2, 2);
  const a1 = summary(20),
    a2 = summary(22);
  const rows = compareChurn([a1, a2], [summary(0, [40, 45, 50]), summary(2, [40, 45, 50])]);
  expect(rows.find((r) => r.metric === "switchMs.p95")).toMatchObject({
    delta: -20,
    repeatSpread: 2,
    reading: "lower",
  });
  expect(rows.find((r) => r.metric === "rendererHeap.idleMiBPer100Switches")).toMatchObject({
    delta: 250,
    reading: "higher",
  });
  const noisy = compareChurn([a1, a2], [summary(20), summary(23)]);
  expect(noisy.find((r) => r.metric === "switchMs.p95")).toMatchObject({
    delta: 0.5,
    repeatSpread: 3,
    reading: "inconclusive",
  });
  expect(() => compareChurn([a1, a2], [a1, summarizeChurn(run(), 2, 3)])).toThrow(
    /different session circuits/,
  );
});
