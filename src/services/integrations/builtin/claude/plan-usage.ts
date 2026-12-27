import type { SDKRateLimitInfo, SDKUsageReport } from "@anthropic-ai/claude-agent-sdk";
import { Option, Schema } from "effect";
import type { IntegrationEvent, PlanLimit } from "../../../../integration-sdk";
import { ClaudeUnavailable } from "./program";

/** Marked experimental in the SDK, so its types prove nothing. Only what is shown is read. */
const UsageReport = Schema.Struct({
  rate_limits: Schema.Struct({
    limits: Schema.Array(
      Schema.Struct({
        kind: Schema.NonEmptyString,
        percent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
        resets_at: Schema.NullOr(Schema.String),
        scope: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              model: Schema.optional(
                Schema.NullOr(Schema.Struct({ display_name: Schema.NonEmptyString })),
              ),
              surface: Schema.optional(
                Schema.NullOr(Schema.Struct({ display_name: Schema.NonEmptyString })),
              ),
            }),
          ),
        ),
      }),
    ),
  }),
});
const decode = Schema.decodeUnknownOption(UsageReport);

export const usageUnavailable = () =>
  new ClaudeUnavailable("Claude didn’t report plan usage. Run /usage in Claude Code to see why.");

const names = new Map([
  ["session", "Session"],
  ["weekly_all", "Week"],
  ["weekly_scoped", "Week"],
]);
/** A limit that is new to Cake is still shown, under Anthropic's own word for it. */
const named = (kind: string) => {
  const words = kind.replaceAll("_", " ");
  return names.get(kind) ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** `undefined` when the plan has no limits. */
export function planLimits(report: SDKUsageReport | undefined): readonly PlanLimit[] | undefined {
  const { limits } = Option.getOrThrowWith(decode(report), usageUnavailable).rate_limits;
  if (!limits.length) return undefined;
  return limits.map(({ kind, percent, resets_at, scope }) => {
    const covered = scope?.model?.display_name ?? scope?.surface?.display_name;
    return {
      name: named(kind),
      ...(covered ? { scope: covered } : null),
      usedPercent: percent,
      ...(resets_at ? { resetsAt: resets_at } : null),
    };
  });
}

/** What an answer to the user's request says about the plan. */
export function planLimitNotice(
  info: SDKRateLimitInfo,
): Extract<IntegrationEvent, { type: "plan-limit" }> | undefined {
  if (info.status !== "rejected") return { type: "plan-limit", reached: false };
  // Claude goes on and bills the request separately, or refused only a model outside the plan.
  if (info.isUsingOverage || info.errorCode === "credits_required") return undefined;
  const { rateLimitType: type, resetsAt } = info;
  // The reset of extra usage says nothing about when the plan itself is back.
  if (type === undefined || type === "overage")
    return { type: "plan-limit", reached: true, limitId: "usage" };
  const scope = type.startsWith("seven_day_") ? type.slice("seven_day_".length) : undefined;
  return {
    type: "plan-limit",
    reached: true,
    limitId: type,
    ...(scope === "opus" || scope === "sonnet" ? { scope } : null),
    // In seconds, which the SDK's types do not say.
    ...(resetsAt === undefined
      ? null
      : { resetsAt: new Date(resetsAt < 1e12 ? resetsAt * 1_000 : resetsAt).toISOString() }),
  };
}
