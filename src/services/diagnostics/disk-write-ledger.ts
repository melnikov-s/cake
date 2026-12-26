import { Schema } from "effect";
import type { DiskWriteFile, DiskWritePeriod } from "../../contracts/application/disk-writes";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const RECENT_BUCKET = 10 * MINUTE;
const MAX_FILES = 64;
const MAX_FILES_PER_HOUR = 20;
const OTHER_FILES = "other files";
const SHOWN_FILES = 10;

const Amount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** `files` holds `[label, bytes, writes]`, which keeps the saved history to a few kilobytes. */
const SavedBucket = Schema.Struct({
  start: Amount,
  system: Amount,
  files: Schema.Array(Schema.Tuple([Schema.String, Amount, Amount])),
});
export const SavedDiskWrites = Schema.Struct({
  version: Schema.Literal(1),
  buckets: Schema.Array(SavedBucket),
  /** When each cause of a warning was last over its limit. */
  warned: Schema.Record(Schema.String, Amount),
});
export interface SavedDiskWrites extends Schema.Schema.Type<typeof SavedDiskWrites> {}

interface Bucket {
  readonly start: number;
  system: number;
  readonly files: Map<string, { bytes: number; writes: number }>;
}

const isId =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{40,}/gi;

/** Groups the files of one store and keeps session IDs and full paths out of logs. */
export function diskWriteLabel(path: string) {
  const label: string[] = [];
  let named = 0;
  for (const segment of path.split(/[\\/]/).filter(Boolean).reverse()) {
    const short = segment.replace(isId, "*");
    label.unshift(short);
    if (!short.startsWith("*")) named += 1;
    if (named === 2 || label.length === 4) break;
  }
  return label.join("/");
}

const add = (bucket: Bucket, label: string, bytes: number, writes: number) => {
  const key = bucket.files.has(label) || bucket.files.size < MAX_FILES ? label : OTHER_FILES;
  const entry = bucket.files.get(key);
  if (entry) {
    entry.bytes += bytes;
    entry.writes += writes;
  } else bucket.files.set(key, { bytes, writes });
};

const largestFirst = (files: Bucket["files"]): DiskWriteFile[] =>
  [...files]
    .map(([file, amount]) => ({ file, ...amount }))
    .sort((a, b) => b.bytes - a.bytes || b.writes - a.writes);

/**
 * Counts what this process writes, in memory. Ten-minute buckets cover the last hour and are
 * merged into hourly ones after that, so a full day stays small enough to save now and then.
 */
export function makeDiskWriteLedger(now: () => number = Date.now) {
  let buckets = new Map<number, Bucket>();
  let systemTotal = 0;

  const bucketAt = (start: number, target = buckets) => {
    let bucket = target.get(start);
    if (!bucket) {
      bucket = { start, system: 0, files: new Map() };
      target.set(start, bucket);
    }
    return bucket;
  };
  const current = () => bucketAt(Math.floor(now() / RECENT_BUCKET) * RECENT_BUCKET);

  const compact = () => {
    const time = now();
    const kept = new Map<number, Bucket>();
    for (const bucket of buckets.values()) {
      if (bucket.start + HOUR <= time - DAY) continue;
      const recent = bucket.start + RECENT_BUCKET > time - HOUR;
      const target = bucketAt(recent ? bucket.start : Math.floor(bucket.start / HOUR) * HOUR, kept);
      target.system += bucket.system;
      for (const [index, { file, bytes, writes }] of largestFirst(bucket.files).entries())
        add(target, recent || index < MAX_FILES_PER_HOUR ? file : OTHER_FILES, bytes, writes);
    }
    buckets = kept;
  };

  const period = (duration: number): DiskWritePeriod => {
    const since = now() - duration;
    const files: Bucket["files"] = new Map();
    let system = 0;
    for (const bucket of buckets.values()) {
      if (bucket.start + RECENT_BUCKET <= since) continue;
      system += bucket.system;
      for (const [file, amount] of bucket.files) {
        const entry = files.get(file) ?? { bytes: 0, writes: 0 };
        files.set(file, {
          bytes: entry.bytes + amount.bytes,
          writes: entry.writes + amount.writes,
        });
      }
    }
    const countedBytes = [...files.values()].reduce((sum, { bytes }) => sum + bytes, 0);
    return {
      bytes: Math.max(system, countedBytes),
      systemBytes: system > 0 ? system : null,
      countedBytes,
      files: largestFirst(files).slice(0, SHOWN_FILES),
    };
  };

  return {
    /** Called right after a write; must stay cheap and must not write. */
    record: (path: string, bytes: number) => add(current(), diskWriteLabel(path), bytes, 1),
    /** Takes the operating system's running total for this process. */
    recordSystem: (total: number) => {
      current().system += Math.max(0, total - systemTotal);
      systemTotal = Math.max(systemTotal, total);
    },
    periods: () => {
      compact();
      const starts = [...buckets.keys()];
      return {
        countedSince: starts.length ? Math.min(...starts) : null,
        lastHour: period(HOUR),
        lastDay: period(DAY),
      };
    },
    save: (): SavedDiskWrites["buckets"] => {
      compact();
      return [...buckets.values()].map(({ start, system, files }) => ({
        start,
        system,
        files: largestFirst(files).map(({ file, bytes, writes }) => [file, bytes, writes] as const),
      }));
    },
    /** Adds an earlier run's history to what this process already counted. */
    restore: (saved: SavedDiskWrites["buckets"]) => {
      for (const { start, system, files } of saved) {
        const bucket = bucketAt(start);
        bucket.system += system;
        for (const [file, bytes, writes] of files) add(bucket, file, bytes, writes);
      }
      compact();
    },
  };
}
export type DiskWriteLedger = ReturnType<typeof makeDiskWriteLedger>;

/** One per process: stores write through plain functions, and the OS counts per process too. */
export const diskWriteLedger = makeDiskWriteLedger();

/** Call after writing a file outside `atomicWriteFile`, which already counts. */
export const countDiskWrite = (path: string, content: string | Uint8Array) =>
  diskWriteLedger.record(path, Buffer.byteLength(content));
