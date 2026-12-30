import { Schema } from "effect";

const Amount = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

/** One time that a main thread did not respond. */
export const Freeze = Schema.Struct({
  id: Schema.String,
  /** When it began. */
  at: Schema.String,
  where: Schema.Literals(["main", "window"]),
  /** Counted only while the computer was awake. */
  seconds: Amount,
  /** Places in Cake's code that were running, innermost first. Empty when unknown. */
  code: Schema.Array(Schema.String),
  /** Whether the process was computing for at least half of the time. */
  busy: Schema.Boolean,
  /** False while it lasts, and when Cake or its window was closed before it ended. */
  ended: Schema.Boolean,
});
export interface Freeze extends Schema.Schema.Type<typeof Freeze> {}

const FreezePeriod = Schema.Struct({ count: Amount, longestSeconds: Amount });

export const FreezeReading = Schema.Struct({
  /** False when the main process cannot be watched, for example without worker threads. */
  watchingMain: Schema.Boolean,
  /** Freezes of Cake's own making. */
  lastHour: FreezePeriod,
  lastDay: FreezePeriod,
  /** Newest first, with pauses that Cake did not cause. */
  recent: Schema.Array(Freeze),
  limits: Schema.Struct({ seconds: Amount }),
  /** One plain sentence when Cake froze within the last day. */
  warning: Schema.NullOr(Schema.String),
});
export interface FreezeReading extends Schema.Schema.Type<typeof FreezeReading> {}

const isNodePlace = (entry: string) => /(?:^| )node:/.test(entry);

/**
 * An open menu, a system dialog and a computer without free processor time also keep a thread
 * from responding. Then none of Cake's code runs and the process computes nothing. Node's own code
 * proves nothing: Electron's native code calls it too, for example after a dialog of the developer
 * tools has closed. When Cake waits in a Node function, Cake's place is in the stack below it.
 */
export const causedByCake = ({ code, busy }: Freeze) =>
  busy || code.some((entry) => !isNodePlace(entry));

/** The place in Cake's own code, rather than in the package or Node function that it called. */
export const placeOf = ({ code }: Pick<Freeze, "code">) =>
  code.find((entry) => /(?:^| )(?:out|src|assets)\//.test(entry)) ?? code[0];

/** See docs/development/resource-use.md. */
export const freezeLimits = { seconds: 5 } as const;
