import { Schema } from "effect";

const Amount = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

const Level = Schema.Struct({ average: Amount, peak: Amount });
export interface Level extends Schema.Schema.Type<typeof Level> {}

/** Current use and its recent history. A peak is the highest one-minute value. */
export const UseLevels = Schema.Struct({ now: Amount, lastHour: Level, lastDay: Level });
export interface UseLevels extends Schema.Schema.Type<typeof UseLevels> {}

const UsePart = Schema.Struct({ part: Schema.String, ...UseLevels.fields });
export interface UsePart extends Schema.Schema.Type<typeof UsePart> {}

const reading = <Limits extends Schema.Struct.Fields>(limits: Limits) => ({
  /** Null until the first minute is recorded. Later than a day ago means a shorter history. */
  countedSince: Schema.NullOr(Schema.String),
  /** Cake itself, all of its processes together. */
  total: UseLevels,
  /** Which part of Cake, largest first. They add up to the total, except for peaks. */
  parts: Schema.Array(UsePart),
  /** Widgets in Cake's windows run in processes of their own and are not in the total. */
  widgets: Schema.NullOr(UseLevels),
  limits: Schema.Struct(limits),
  /** One plain sentence while a limit is exceeded. */
  warning: Schema.NullOr(Schema.String),
});

export const MemoryReading = Schema.Struct({
  /** `footprint` is what Activity Monitor shows. `resident` counts shared pages repeatedly. */
  measure: Schema.Literals(["footprint", "resident"]),
  ...reading({ bytes: Amount, minutes: Amount }),
});
export interface MemoryReading extends Schema.Schema.Type<typeof MemoryReading> {}

/** Percentages of one processor core, so more than 100 is possible. */
export const CpuReading = Schema.Struct({
  cores: Amount,
  ...reading({ idlePercent: Amount, minutes: Amount }),
});
export interface CpuReading extends Schema.Schema.Type<typeof CpuReading> {}

export const MAIN_PROCESS = "Main process";
export const WINDOWS = "Windows";
export const WIDGETS = "Widgets";

/** One operating-system process that is known to be Cake's own, or to run widgets for it. */
export interface OwnProcess {
  readonly pid: number;
  /** A plain name. Processes with the same name are shown together. */
  readonly part: string;
}

const MB = 1_024 * 1_024;

/** Measured on December 26, 2026; see docs/development/resource-use.md. */
export const memoryLimits = { bytes: 3_072 * MB, minutes: 15 } as const;
export const cpuLimits = { idlePercent: 25, minutes: 15 } as const;

/** Binary units under decimal names, as Activity Monitor shows memory. */
export function formatMemory(bytes: number) {
  const megabytes = bytes / MB;
  if (megabytes < 10) return `${Number(megabytes.toFixed(1))} MB`;
  return megabytes < 1_000
    ? `${Math.round(megabytes)} MB`
    : `${(megabytes / 1_024).toFixed(megabytes < 10_240 ? 2 : 1)} GB`;
}

export const formatCpu = (percent: number) =>
  `${percent < 10 ? Number(percent.toFixed(1)) : Math.round(percent)}%`;
