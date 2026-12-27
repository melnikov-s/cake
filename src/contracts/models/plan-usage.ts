import { Schema } from "effect";

/** Something whose plan usage Cake can show, or only link to. */
export const PlanUsageSource = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  /** The provider's own page. Cake reads nothing for it. */
  page: Schema.optionalKey(Schema.String),
});
export interface PlanUsageSource extends Schema.Schema.Type<typeof PlanUsageSource> {}

export const PlanUsageRequest = Schema.Struct({
  id: Schema.NonEmptyString,
  /** Ask the provider again, even if it answered a moment ago. */
  refresh: Schema.optionalKey(Schema.Boolean),
});
export interface PlanUsageRequest extends Schema.Schema.Type<typeof PlanUsageRequest> {}

export const PlanLimit = Schema.Struct({
  name: Schema.NonEmptyString,
  scope: Schema.optionalKey(Schema.NonEmptyString),
  usedPercent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resetsAt: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((value: string) => !Number.isNaN(Date.parse(value)), {
        message: "Expected a date",
      }),
    ),
  ),
});
export interface PlanLimit extends Schema.Schema.Type<typeof PlanLimit> {}

export const PlanUsage = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("read"),
    readAt: Schema.Finite,
    limits: Schema.Array(PlanLimit),
  }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    readAt: Schema.Finite,
    reason: Schema.String,
  }),
  /** No plan applies, such as with an API key. There is nothing to show. */
  Schema.Struct({ status: Schema.Literal("none") }),
]);
export type PlanUsage = typeof PlanUsage.Type;
