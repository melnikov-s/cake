import { Schema } from "effect";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const DiskWriteFile = Schema.Struct({
  /** The end of the path, with session and record IDs replaced by `*`. */
  file: Schema.String,
  bytes: Count,
  writes: Count,
});
export interface DiskWriteFile extends Schema.Schema.Type<typeof DiskWriteFile> {}

export const DiskWritePeriod = Schema.Struct({
  /** The larger of the two counts below: each misses writes that the other one sees. */
  bytes: Count,
  /** What macOS counted for this process. Null where no such count exists. */
  systemBytes: Schema.NullOr(Count),
  /** What Cake's own file writers counted. Leaves out databases and Pi's transcripts. */
  countedBytes: Count,
  /** Largest first. */
  files: Schema.Array(DiskWriteFile),
});
export interface DiskWritePeriod extends Schema.Schema.Type<typeof DiskWritePeriod> {}

export const DiskWriteReading = Schema.Struct({
  /** Null until something was counted. A later start than a day ago means a shorter history. */
  countedSince: Schema.NullOr(Schema.String),
  lastHour: DiskWritePeriod,
  lastDay: DiskWritePeriod,
  limits: Schema.Struct({ fileBytesPerDay: Count, totalBytesPerDay: Count }),
  /** One plain sentence while the last day is over a limit. */
  warning: Schema.NullOr(Schema.String),
});
export interface DiskWriteReading extends Schema.Schema.Type<typeof DiskWriteReading> {}

const GB = 1_000_000_000;

/**
 * Measured on December 26, 2026; see docs/development/resource-use.md. Rewriting one 9 MB file
 * every minute is 13 GB a day, and the incident behind these limits wrote 137 GB in 14 hours.
 */
export const diskWriteLimits = {
  fileBytesPerDay: 4 * GB,
  totalBytesPerDay: 20 * GB,
} as const;

/** Decimal units, as macOS shows them. */
export function formatDiskBytes(bytes: number) {
  if (bytes < 1_000) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1_000;
  let unit = 0;
  while (Number(value.toPrecision(3)) >= 1_000 && unit < units.length - 1) {
    value /= 1_000;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))} ${units[unit]}`;
}
