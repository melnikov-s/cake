import { Schema } from "effect";

/** Something whose plan usage Cake can show. */
export const PlanUsageSource = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  /** The provider's own page, for when Cake can't read the usage. */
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

/** Whose plan it is, where that isn't sure to be the account that Cake's models run on. */
export const PlanAccount = Schema.Struct({
  /** Can hold an email address. Only for the user's own view: never log it or give it to an agent. */
  name: Schema.optionalKey(Schema.NonEmptyString),
  note: Schema.NonEmptyString,
});
export interface PlanAccount extends Schema.Schema.Type<typeof PlanAccount> {}

export const PlanUsage = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("read"),
    readAt: Schema.Finite,
    limits: Schema.Array(PlanLimit),
    account: Schema.optionalKey(PlanAccount),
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

const plan = {
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  readAt: Schema.String,
};
/** What an agent may learn about a plan, never whose it is. */
export const AgentPlanUsage = Schema.Union([
  Schema.Struct({
    ...plan,
    status: Schema.Literal("read"),
    limits: Schema.Array(PlanLimit),
    note: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    ...plan,
    status: Schema.Literal("unavailable"),
    reason: Schema.String,
    page: Schema.optionalKey(Schema.String),
  }),
]);
export type AgentPlanUsage = typeof AgentPlanUsage.Type;
