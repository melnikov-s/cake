import { distribution } from "./regression.ts";

/** Raw checkpoints from the isolated app. Keep OS working sets separate: shared pages overlap. */
export type MemorySample = {
  mainHeapUsedBytes: number;
  rendererHeapUsedBytes: number;
  processes: { pid: number; role: string; workingSetBytes: number }[];
};
export type ChurnRun = {
  initialIdle: MemorySample;
  /** Renderer heap after a forced collection, during the first visit to each session. */
  distinct: { visited: number; rendererHeapUsedBytes: number }[];
  laps: {
    visits: { destination: number; switchMs: number; inputMs: number; memory: MemorySample }[];
    idle: MemorySample;
  }[];
};

const MiB = 1024 ** 2;
const primaryRoles = ["main", "renderer"] as const;
const memoryKeys = ["mainHeap", "rendererHeap", "mainWorkingSet", "rendererWorkingSet"] as const;
const bytes = (value: number) => Number.isSafeInteger(value) && value >= 0;

function memoryValues(sample: MemorySample) {
  const processBytes = (role: string) =>
    sample.processes.find((p) => p.role === role)!.workingSetBytes;
  return {
    mainHeap: sample.mainHeapUsedBytes / MiB,
    rendererHeap: sample.rendererHeapUsedBytes / MiB,
    mainWorkingSet: processBytes("main") / MiB,
    rendererWorkingSet: processBytes("renderer") / MiB,
  };
}

function latency(visits: ChurnRun["laps"][number]["visits"]) {
  return {
    switchMs: distribution(visits.map((visit) => visit.switchMs)),
    inputMs: distribution(visits.map((visit) => visit.inputMs)),
  };
}

function slope(points: readonly (readonly [x: number, y: number])[]) {
  const mean = (axis: 0 | 1) => points.reduce((sum, p) => sum + p[axis], 0) / points.length;
  const [meanX, meanY] = [mean(0), mean(1)];
  let xy = 0;
  let xx = 0;
  for (const [x, y] of points) {
    xy += (x - meanX) * (y - meanY);
    xx += (x - meanX) ** 2;
  }
  return xy / xx;
}

/** Slope through equally spaced idle checkpoints, beginning *after* warm-up. */
const slopePer100 = (values: number[], switchesPerLap: number) =>
  100 * slope(values.map((value, index) => [index * switchesPerLap, value]));

/** What each session costs the first time it is opened. Laps over the same sessions, warm-up
 * included, can't show it. The second half tells whether retention has reached its limit. */
function distinctGrowth(points: ChurnRun["distinct"], sessions: number) {
  if (
    points.at(-1)?.visited !== sessions ||
    points.some(
      (point, i) =>
        point.visited <= (points[i - 1]?.visited ?? 0) || !bytes(point.rendererHeapUsedBytes),
    )
  )
    throw new Error("Incomplete or out-of-order distinct-session checkpoints");
  const heap = points.map((point) => [point.visited, point.rendererHeapUsedBytes / MiB] as const);
  const later = heap.filter(([visited]) => visited >= sessions / 2);
  if (later.length < 2) throw new Error("Need two checkpoints in the second half of the sessions");
  return {
    rendererHeapMiB: heap.map(([visited, MiB]) => ({ visited, MiB })),
    MiBPerSession: slope(heap),
    laterMiBPerSession: slope(later),
  };
}

export function summarizeChurn(run: ChurnRun, sessions: number, measuredLaps: number) {
  if (
    !Number.isSafeInteger(sessions) ||
    sessions < 2 ||
    !Number.isSafeInteger(measuredLaps) ||
    measuredLaps < 1 ||
    run.laps.length !== measuredLaps + 1
  )
    throw new Error("Need one warm-up lap followed by every requested measured lap");
  for (const [index, lap] of run.laps.entries()) {
    if (
      lap.visits.length !== sessions ||
      lap.visits.some((visit, i) => visit.destination !== (i + 1) % sessions)
    )
      throw new Error(`Incomplete or out-of-order session circuit on lap ${index + 1}`);
  }
  const samples = [
    run.initialIdle,
    ...run.laps.flatMap((lap) => [...lap.visits.map((v) => v.memory), lap.idle]),
  ];
  const peakByPid = new Map<number, { pid: number; role: string; observedPeakMiB: number }>();
  for (const sample of samples) {
    if (!bytes(sample.mainHeapUsedBytes) || !bytes(sample.rendererHeapUsedBytes))
      throw new Error("Invalid JS heap measurement");
    if (new Set(sample.processes.map((p) => p.pid)).size !== sample.processes.length)
      throw new Error("Duplicate process in a checkpoint");
    for (const role of primaryRoles) {
      const matches = sample.processes.filter((p) => p.role === role);
      if (
        matches.length !== 1 ||
        matches[0]!.pid !== run.initialIdle.processes.find((p) => p.role === role)?.pid
      )
        throw new Error(`Missing, ambiguous or replaced ${role} process`);
    }
    for (const p of sample.processes) {
      if (!Number.isSafeInteger(p.pid) || p.pid < 1 || !p.role || !bytes(p.workingSetBytes))
        throw new Error("Invalid process working set");
      const prev = peakByPid.get(p.pid);
      peakByPid.set(p.pid, {
        pid: p.pid,
        role: p.role,
        observedPeakMiB: Math.max(prev?.observedPeakMiB ?? 0, p.workingSetBytes / MiB),
      });
    }
  }
  const checkpoints = samples.map(memoryValues);
  const laps = run.laps.map((lap, i) => ({
    warmup: i === 0,
    switchesSinceStart: (i + 1) * sessions,
    latency: latency(lap.visits),
    idleMiB: memoryValues(lap.idle),
  }));
  const lastIdle = run.laps.at(-1)!.idle;
  const memory = memoryKeys.map((metric) => {
    const idles = laps.map((lap) => lap.idleMiB[metric]);
    return {
      metric,
      observedPeakMiB: Math.max(...checkpoints.map((s) => s[metric])),
      finalIdleMiB: idles.at(-1)!,
      idleMiBPer100Switches: slopePer100(idles, sessions),
    };
  });
  return {
    sessions,
    measuredLaps,
    latency: latency(run.laps.slice(1).flatMap((lap) => lap.visits)),
    initialIdleMiB: memoryValues(run.initialIdle),
    distinct: distinctGrowth(run.distinct, sessions),
    laps,
    memory,
    processes: Array.from(peakByPid.values(), (p) => {
      const final = lastIdle.processes.find((process) => process.pid === p.pid);
      return { ...p, finalIdleMiB: final ? final.workingSetBytes / MiB : null };
    }),
  };
}

export type ChurnSummary = ReturnType<typeof summarizeChurn>;

/** Each revision runs twice, in separate fresh launches. Spread is descriptive, not a CI budget. */
export function compareChurn(
  control: [ChurnSummary, ChurnSummary],
  candidate: [ChurnSummary, ChurnSummary],
) {
  const runs = [...control, ...candidate];
  if (
    runs.some(
      (s) => s.sessions !== control[0].sessions || s.measuredLaps !== control[0].measuredLaps,
    )
  )
    throw new Error("Cannot compare different session circuits");
  const row = (metric: string, get: (s: ChurnSummary) => number) => {
    const a1 = get(control[0]);
    const a2 = get(control[1]);
    const b1 = get(candidate[0]);
    const b2 = get(candidate[1]);
    const delta = (b1 - a1 + (b2 - a2)) / 2;
    const repeatSpread = Math.max(Math.abs(a1 - a2), Math.abs(b1 - b2));
    const reading =
      Math.abs(delta) <= repeatSpread ? "inconclusive" : delta < 0 ? "lower" : "higher";
    return { metric, a1, a2, b1, b2, delta, repeatSpread, reading };
  };
  return [
    ...(["switchMs", "inputMs"] as const).flatMap((metric) =>
      (["median", "p95"] as const).map((stat) =>
        row(`${metric}.${stat}`, (s) => s.latency[metric][stat]),
      ),
    ),
    row("rendererHeap.MiBPerDistinctSession", (s) => s.distinct.MiBPerSession),
    row("rendererHeap.laterMiBPerDistinctSession", (s) => s.distinct.laterMiBPerSession),
    ...memoryKeys.flatMap((metric) =>
      (["observedPeakMiB", "finalIdleMiB", "idleMiBPer100Switches"] as const).map((stat) =>
        row(`${metric}.${stat}`, (s) => s.memory.find((m) => m.metric === metric)![stat]),
      ),
    ),
  ];
}
