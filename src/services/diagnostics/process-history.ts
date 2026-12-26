import { Schema } from "effect";
import type { Level, UseLevels, UsePart } from "../../contracts/application/process-use";
import { WIDGETS, type OwnProcess } from "../../contracts/application/process-use";
import type { UsageReading } from "./process-usage";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RECENT_BUCKET = 10 * MINUTE;
/** How far back a limit may look for quiet minutes between agents' work. */
const KEPT_SAMPLES = 3 * HOUR;
/** Shorter readings, such as two visits to the page, would make a peak of a moment. */
const SHORTEST_CURRENT = 5_000;
/** Everything of Cake's own. Kept beside the parts because peaks do not add up. */
export const TOTAL = "total";

const Amount = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
/** `parts` holds `[part, average bytes, peak bytes, average percent, peak percent]`. */
const SavedBucket = Schema.Struct({
  start: Amount,
  ms: Amount,
  parts: Schema.Array(Schema.Tuple([Schema.String, Amount, Amount, Amount, Amount])),
});
export const SavedProcessUse = Schema.Struct({
  version: Schema.Literal(1),
  buckets: Schema.Array(SavedBucket),
  /** When each exceeded limit was last over. */
  warned: Schema.Record(Schema.String, Amount),
});
export interface SavedProcessUse extends Schema.Schema.Type<typeof SavedProcessUse> {}

interface PartUse {
  readonly bytes: number;
  readonly percent: number;
}

/** What each part used between two readings. */
interface Stretch {
  readonly ms: number;
  readonly parts: ReadonlyMap<string, PartUse>;
}

/** One stretch of the history, normally a minute. */
export interface UseSample extends Stretch {
  readonly at: number;
  /** What the limits judge: the total without processes that hosted pages share. */
  readonly judged: PartUse;
  readonly idle: boolean;
}

interface Bucket {
  readonly start: number;
  ms: number;
  readonly parts: Map<
    string,
    { byteMs: number; peakBytes: number; percentMs: number; peakPercent: number }
  >;
}

type Resource = "memory" | "cpu";

const isCake = (part: string) => part !== WIDGETS && part !== TOTAL;
const add = (left: PartUse, right: PartUse): PartUse => ({
  bytes: left.bytes + right.bytes,
  percent: left.percent + right.percent,
});
const NOTHING: PartUse = { bytes: 0, percent: 0 };

/**
 * The most recent stretch of at least `minutes`, if every sample in it is at or over the limit.
 * An average would let one short spike pass for sustained use.
 */
export function sustained(
  samples: readonly UseSample[],
  minutes: number,
  isOver: (use: PartUse) => boolean,
) {
  let ms = 0;
  for (let index = samples.length - 1; index >= 0; index--) {
    const sample = samples[index]!;
    if (!isOver(sample.judged)) return false;
    ms += sample.ms;
    if (ms >= minutes * MINUTE) return true;
  }
  return false;
}

/** Turns readings of running totals into levels over time. Pure, apart from the clock. */
export function makeProcessHistory(now: () => number = Date.now) {
  let buckets = new Map<number, Bucket>();
  let samples: UseSample[] = [];
  /** The last two readings: a page that opens right after one still gets a real stretch. */
  let previous: UsageReading | undefined;
  let earlier: UsageReading | undefined;

  const measure = (
    from: UsageReading,
    to: UsageReading,
    processes: readonly OwnProcess[],
  ): Stretch => {
    const ms = Math.max(1, to.awakeMs - from.awakeMs);
    const before = new Map(
      from.processes.map((usage) => [`${usage.pid}:${usage.startedAt}`, usage]),
    );
    const names = new Map(processes.map(({ pid, part }) => [pid, part]));
    const parts = new Map<string, PartUse>();
    for (const usage of to.processes) {
      const part = names.get(usage.pid);
      if (!part) continue;
      // A process missing from the earlier reading started since, so all its time counts.
      const cpuMs = usage.cpuMs - (before.get(`${usage.pid}:${usage.startedAt}`)?.cpuMs ?? 0);
      const use = { bytes: usage.memoryBytes, percent: Math.max(0, (cpuMs / ms) * 100) };
      parts.set(part, add(parts.get(part) ?? NOTHING, use));
    }
    parts.set(
      TOTAL,
      [...parts].reduce((sum, [part, use]) => (isCake(part) ? add(sum, use) : sum), NOTHING),
    );
    return { ms, parts };
  };

  const merge = (
    target: Map<number, Bucket>,
    start: number,
    ms: number,
    parts: Iterable<
      readonly [string, { bytes: number; peakBytes: number; percent: number; peakPercent: number }]
    >,
  ) => {
    let bucket = target.get(start);
    if (!bucket) target.set(start, (bucket = { start, ms: 0, parts: new Map() }));
    bucket.ms += ms;
    for (const [part, use] of parts) {
      const entry = bucket.parts.get(part) ?? {
        byteMs: 0,
        peakBytes: 0,
        percentMs: 0,
        peakPercent: 0,
      };
      entry.byteMs += use.bytes * ms;
      entry.percentMs += use.percent * ms;
      entry.peakBytes = Math.max(entry.peakBytes, use.peakBytes);
      entry.peakPercent = Math.max(entry.peakPercent, use.peakPercent);
      bucket.parts.set(part, entry);
    }
  };
  const averaged = ({ ms, parts }: Bucket) =>
    [...parts].map(
      ([part, { byteMs, peakBytes, percentMs, peakPercent }]) =>
        [part, { bytes: byteMs / ms, peakBytes, percent: percentMs / ms, peakPercent }] as const,
    );

  const compact = () => {
    const time = now();
    const kept = new Map<number, Bucket>();
    for (const bucket of buckets.values()) {
      if (bucket.start + HOUR <= time - DAY || bucket.ms <= 0) continue;
      const recent = bucket.start + RECENT_BUCKET > time - HOUR;
      const start = recent ? bucket.start : Math.floor(bucket.start / HOUR) * HOUR;
      merge(kept, start, bucket.ms, averaged(bucket));
    }
    buckets = kept;
  };

  /** Averages are over the time Cake was running and the computer awake. */
  const levels = (resource: Resource, duration: number) => {
    const since = now() - duration;
    const result = new Map<string, { sum: number; peak: number }>();
    let ms = 0;
    for (const bucket of buckets.values()) {
      if (bucket.start + RECENT_BUCKET <= since) continue;
      ms += bucket.ms;
      for (const [part, use] of bucket.parts) {
        const entry = result.get(part) ?? { sum: 0, peak: 0 };
        entry.sum += resource === "memory" ? use.byteMs : use.percentMs;
        entry.peak = Math.max(entry.peak, resource === "memory" ? use.peakBytes : use.peakPercent);
        result.set(part, entry);
      }
    }
    return (part: string) => {
      const entry = result.get(part);
      return entry && ms > 0 ? { average: entry.sum / ms, peak: entry.peak } : undefined;
    };
  };

  return {
    /** The first reading only starts the clock: use since Cake's start is mostly startup. */
    record: (
      reading: UsageReading,
      processes: readonly OwnProcess[],
      { idle, shared }: { readonly idle: boolean; readonly shared: ReadonlySet<string> },
    ) => {
      const from = previous;
      // A stretch too short to say anything joins the next one.
      if (from && reading.awakeMs - from.awakeMs < SHORTEST_CURRENT) return;
      earlier = previous;
      previous = reading;
      if (!from) return;
      const { ms, parts } = measure(from, reading, processes);
      const at = now();
      const judged = [...parts].reduce(
        (sum, [part, use]) => (isCake(part) && !shared.has(part) ? add(sum, use) : sum),
        NOTHING,
      );
      samples = [
        ...samples.filter((sample) => sample.at > at - KEPT_SAMPLES),
        { at, ms, parts, judged, idle },
      ];
      merge(
        buckets,
        Math.floor(at / RECENT_BUCKET) * RECENT_BUCKET,
        ms,
        [...parts].map(
          ([part, { bytes, percent }]) =>
            [part, { bytes, peakBytes: bytes, percent, peakPercent: percent }] as const,
        ),
      );
    },
    samples: (): readonly UseSample[] => samples,
    /** Use can only be told from two readings. */
    started: () => previous !== undefined,
    start: (reading: UsageReading) => {
      previous = reading;
    },
    /** How use rose, for a record of a violation: the last hour by minute, the day by hour. */
    trend: () => {
      compact();
      const minutes = samples.filter(({ at }) => at > now() - HOUR);
      const hours = [...buckets.values()].sort((a, b) => a.start - b.start);
      const columns = (
        rows: readonly { readonly at: number; readonly parts: ReadonlyMap<string, PartUse> }[],
      ) => {
        const names = [...new Set(rows.flatMap(({ parts }) => [...parts.keys()]))];
        const column = (of: (use: PartUse) => number) =>
          Object.fromEntries(
            names.map((name) => [name, rows.map(({ parts }) => of(parts.get(name) ?? NOTHING))]),
          );
        return {
          times: rows.map(({ at }) => new Date(at).toISOString().slice(0, 16)),
          megabytes: column(({ bytes }) => Math.round(bytes / 1_048_576)),
          cpuPercent: column(({ percent }) => Math.round(percent)),
        };
      };
      return {
        byMinute: columns(minutes),
        byHour: columns(
          hours.map((bucket) => ({ at: bucket.start, parts: new Map(averaged(bucket)) })),
        ),
      };
    },
    /** What is used right now, with the recorded history beside it. */
    levels: (reading: UsageReading, processes: readonly OwnProcess[]) => {
      compact();
      const recent = previous && reading.awakeMs - previous.awakeMs < SHORTEST_CURRENT;
      const from = (recent ? earlier : undefined) ?? previous ?? reading;
      const current = measure(from, reading, processes).parts;
      const starts = [...buckets.keys()];
      const describe = (resource: Resource) => {
        const hour = levels(resource, HOUR);
        const day = levels(resource, DAY);
        const of = (part: string): UseLevels => {
          const use = current.get(part) ?? NOTHING;
          const value = resource === "memory" ? use.bytes : use.percent;
          const only = { average: value, peak: value };
          const round = (amount: number) =>
            resource === "memory" ? Math.round(amount) : Number(amount.toFixed(2));
          const rounded = ({ average, peak }: Level) => ({
            average: round(average),
            peak: round(peak),
          });
          return {
            now: round(value),
            lastHour: rounded(hour(part) ?? only),
            lastDay: rounded(day(part) ?? only),
          };
        };
        const names = new Set([
          ...current.keys(),
          ...[...buckets.values()].flatMap(({ parts }) => [...parts.keys()]),
        ]);
        const parts: UsePart[] = [...names]
          .filter(isCake)
          .map((part) => ({ part, ...of(part) }))
          .sort((a, b) => b.lastDay.average - a.lastDay.average);
        return { total: of(TOTAL), parts, widgets: names.has(WIDGETS) ? of(WIDGETS) : null };
      };
      return {
        countedSince: starts.length ? Math.min(...starts) : null,
        memory: describe("memory"),
        cpu: describe("cpu"),
      };
    },
    save: (): SavedProcessUse["buckets"] => {
      compact();
      return [...buckets.values()].map((bucket) => ({
        start: bucket.start,
        ms: Math.round(bucket.ms),
        parts: averaged(bucket).map(
          ([part, use]) =>
            [
              part,
              Math.round(use.bytes),
              Math.round(use.peakBytes),
              Number(use.percent.toFixed(2)),
              Number(use.peakPercent.toFixed(2)),
            ] as const,
        ),
      }));
    },
    restore: (saved: SavedProcessUse["buckets"]) => {
      for (const { start, ms, parts } of saved)
        merge(
          buckets,
          start,
          ms,
          parts.map(
            ([part, bytes, peakBytes, percent, peakPercent]) =>
              [part, { bytes, peakBytes, percent, peakPercent }] as const,
          ),
        );
      compact();
    },
  };
}
