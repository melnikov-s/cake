import { Option, Schema } from "effect";
import type { PlanLimit } from "../../../../integration-sdk";
import { usageUnavailable } from "./program";

const UsageOutput = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.Literal("SUCCESS"),
    command: Schema.Struct({
      data: Schema.Struct({
        groups: Schema.Array(
          Schema.Struct({
            name: Schema.NonEmptyString,
            buckets: Schema.Array(
              Schema.Struct({
                name: Schema.NonEmptyString,
                window: Schema.optional(Schema.String),
                remaining_fraction: Schema.Finite.check(
                  Schema.isBetween({ minimum: 0, maximum: 1 }),
                ),
                /** Absent while nothing of the limit is used. */
                reset_time: Schema.optional(Schema.NullOr(Schema.String)),
              }),
            ),
          }),
        ),
      }),
    }),
  }),
);
const decode = Schema.decodeUnknownOption(UsageOutput);
const names = new Map([
  ["5h", "5 hours"],
  ["weekly", "Week"],
]);

/** `agy` reports what is left; Cake shows what is used. `undefined` when there are no limits. */
export function planLimits(output: string): readonly PlanLimit[] | undefined {
  const { groups } = Option.getOrThrowWith(decode(output), usageUnavailable).command.data;
  const limits = groups.flatMap(({ name: scope, buckets }) =>
    buckets.map(({ name, window, remaining_fraction, reset_time }) => ({
      name: names.get(window ?? "") ?? name,
      scope,
      usedPercent: (1 - remaining_fraction) * 100,
      ...(reset_time ? { resetsAt: reset_time } : null),
    })),
  );
  return limits.length ? limits : undefined;
}
