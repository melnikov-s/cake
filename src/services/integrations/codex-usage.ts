import { Schema } from "effect";
import type { PlanAccount, PlanLimit } from "../../contracts/models/plan-usage";
import { answerTimeout, CodexUnavailable, startCodex } from "./codex-server";

/** Pi's provider for Codex. */
export const codexId = "openai-codex";

const maybe = <S extends Schema.Constraint>(schema: S) => Schema.optional(Schema.NullOr(schema));
const Account = Schema.Struct({
  account: Schema.NullOr(
    Schema.Struct({
      type: Schema.String,
      email: maybe(Schema.String),
      workspaceName: maybe(Schema.String),
      planType: maybe(Schema.String),
    }),
  ),
});
const Percent = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
/** In seconds. Within what a date can hold. */
const ResetTime = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 8.64e12 }));
const Window = Schema.Struct({
  usedPercent: Percent,
  windowDurationMins: maybe(Schema.Finite),
  resetsAt: maybe(ResetTime),
});
const Limits = Schema.Struct({
  limitId: maybe(Schema.String),
  limitName: maybe(Schema.String),
  primary: maybe(Window),
  secondary: maybe(Window),
  individualLimit: maybe(
    Schema.Struct({
      limit: Schema.String,
      remainingPercent: Schema.Finite.check(Schema.isLessThanOrEqualTo(100)),
      resetsAt: maybe(ResetTime),
    }),
  ),
});
const Usage = Schema.Struct({
  rateLimits: Limits,
  /** Every limit, the one in `rateLimits` included. Absent in older versions. */
  rateLimitsByLimitId: maybe(Schema.Record(Schema.String, Limits)),
});

/** OpenAI names a period only by its length. */
function periodName(minutes: number | null | undefined) {
  if (!minutes || minutes < 0) return "Limit";
  const [count, unit] =
    minutes >= 1440
      ? [Math.round(minutes / 1440), "day"]
      : minutes >= 60
        ? [Math.round(minutes / 60), "hour"]
        : [Math.round(minutes), "minute"];
  if (unit === "day" && count === 7) return "Week";
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function planLimits({ rateLimits, rateLimitsByLimitId }: typeof Usage.Type): readonly PlanLimit[] {
  const all = Object.values(rateLimitsByLimitId ?? {});
  const limits = (all.length ? all : [rateLimits]).flatMap((limit) => {
    // The plan's main limit has no name of its own.
    const scope = limit.limitName || (limit.limitId === "codex" ? undefined : limit.limitId);
    const row = (name: string, usedPercent: number, resetsAt: number | null | undefined) => ({
      name,
      ...(scope ? { scope } : null),
      usedPercent,
      ...(resetsAt ? { resetsAt: new Date(resetsAt * 1000).toISOString() } : null),
    });
    const spend = limit.individualLimit;
    return [
      ...[limit.primary, limit.secondary].flatMap((window) =>
        window
          ? [row(periodName(window.windowDurationMins), window.usedPercent, window.resetsAt)]
          : [],
      ),
      ...(spend && spend.limit !== "unlimited"
        ? [row("Spending limit", 100 - spend.remainingPercent, spend.resetsAt)]
        : []),
    ];
  });
  if (!limits.length) throw new CodexUnavailable("OpenAI reported no limits for this plan.");
  return limits;
}

function planAccount({ account }: typeof Account.Type): PlanAccount {
  if (!account) throw new CodexUnavailable("Codex is signed out.");
  if (account.type === "apiKey")
    throw new CodexUnavailable("Codex uses an API key, which has no plan limits.");
  if (account.type !== "chatgpt") throw new CodexUnavailable("Codex isn’t signed in with ChatGPT.");
  const plan = account.planType === "unknown" ? "" : (account.planType ?? "").replaceAll("_", " ");
  const name = [account.email, account.workspaceName, plan.charAt(0).toUpperCase() + plan.slice(1)]
    .filter(Boolean)
    .join(" · ");
  return {
    ...(name ? { name } : null),
    // Pi gives out its account only together with the sign-in token, which Cake must not read. So
    // Cake can't tell whether both are the same.
    note: "Codex’s own sign-in. GPT models in Cake may use another account.",
  };
}

/**
 * How much of the ChatGPT plan is used, from OpenAI's own program with its own sign-in. It starts
 * no conversation and no model turn, and Cake never sees the sign-in.
 */
export async function readCodexUsage(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
  timeout = answerTimeout,
): Promise<{ readonly limits: readonly PlanLimit[]; readonly account: PlanAccount }> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const codex = await startCodex(env, limit);
  try {
    const account = planAccount(
      await codex.request("account/read", Account, { refreshToken: false }),
    );
    const limits = planLimits(await codex.request("account/rateLimits/read", Usage));
    return { limits, account };
  } finally {
    await codex.close();
  }
}
