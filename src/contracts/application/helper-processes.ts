import { Schema } from "effect";

const Amount = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

/** A helper that Cake started and no longer uses. Never its command line. */
export const AbandonedHelper = Schema.Struct({
  /** Cake's own name for the kind of helper. */
  part: Schema.String,
  /** Lets the user find it in the system's process list. Cake never stops it. */
  pid: Schema.Int,
  startedAt: Schema.String,
  memoryBytes: Amount,
  /** Whether the Cake that started it has ended, or this Cake told it to stop and it did not. */
  reason: Schema.Literals(["earlier-run", "did-not-stop"]),
});
export interface AbandonedHelper extends Schema.Schema.Type<typeof AbandonedHelper> {}

export const HelperReading = Schema.Struct({
  /** Helpers that this Cake runs now and still uses. */
  running: Amount,
  abandoned: Schema.Array(AbandonedHelper),
  limits: Schema.Struct({ minutes: Amount }),
  /** One plain sentence while a helper is abandoned. */
  warning: Schema.NullOr(Schema.String),
});
export interface HelperReading extends Schema.Schema.Type<typeof HelperReading> {}

/** Cake gives its helpers seconds to stop. See docs/development/resource-use.md. */
export const helperLimits = { minutes: 5 } as const;
