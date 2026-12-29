import { Clock, Effect, Option } from "effect";
import { codexPlan, planAvailability, planIdOf } from "../../contracts/triggers/plan-limits";
import type { Plan, PlanHold } from "../../contracts/triggers/trigger-data";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { PlanUsages } from "../../services/integrations/PlanUsages";
import { PiModels } from "../../services/pi/PiModels";
import { PlanLimits } from "../../services/plan-limits/PlanLimits";

/** Plans whose limits reach Cake with the user's own requests. Asks no provider. */
export const plans = Effect.fn("Triggers.plans")(function* () {
  const registry = yield* IntegrationRegistry;
  const found: Plan[] = [];
  for (const { id, name } of yield* registry.list()) {
    const integration = yield* registry.get(id).pipe(Effect.option);
    if (Option.isSome(integration) && integration.value.reportsPlanLimits) found.push({ id, name });
  }
  const models = yield* (yield* PiModels).list().pipe(Effect.orElseSucceed(() => []));
  if (models.some(({ provider, authenticated }) => provider === codexPlan.id && authenticated))
    found.push(codexPlan);
  return found;
});

/** What an agent calls a plan: its name, its ID, or Codex for ChatGPT. */
export const findPlan = (all: readonly Plan[], name: string) => {
  const wanted = name.trim().toLowerCase();
  return all.find(
    (plan) =>
      plan.id.toLowerCase() === wanted ||
      plan.name.toLowerCase() === wanted ||
      (plan.id === codexPlan.id && wanted === "codex"),
  );
};

export const planNamed = Effect.fn("Triggers.planNamed")(function* (id: string) {
  if (id === codexPlan.id) return codexPlan;
  const integration = yield* (yield* IntegrationRegistry).get(id).pipe(Effect.option);
  return { id, name: Option.isSome(integration) ? integration.value.name : id } satisfies Plan;
});

/** The plan that pays for a model, if Cake hears of its refusals. */
export const reportingPlan = Effect.fn("Triggers.reportingPlan")(function* (
  model: Parameters<typeof planIdOf>[0],
) {
  const planId = planIdOf(model);
  if (planId === undefined || planId === codexPlan.id) return planId;
  const integration = yield* (yield* IntegrationRegistry).get(planId).pipe(Effect.option);
  return Option.isSome(integration) && integration.value.reportsPlanLimits ? planId : undefined;
});

/** Set while the plan that pays for a model is out. */
export const planHold = Effect.fn("Triggers.planHold")(function* (model: {
  readonly integration?: string | undefined;
  readonly provider?: string | undefined;
  readonly modelId?: string | undefined;
}) {
  const planId = planIdOf(model);
  if (!planId) return undefined;
  const now = yield* Clock.currentTimeMillis;
  const availability = (yield* PlanLimits).availability(planId, now, model.modelId);
  if (!availability.out) return undefined;
  const { until, refused } = availability;
  return {
    plan: yield* planNamed(planId),
    ...(until === undefined ? null : { until }),
    ...(refused ? { refused } : null),
  } satisfies PlanHold;
});

/**
 * A limit reached outside Cake is unknown to it. Whoever waits for a reset expects one, so this
 * looks once, with the same read that shows plan usage.
 */
export const lookForLimit = Effect.fn("Triggers.lookForLimit")(function* (planId: string) {
  const limits = yield* PlanLimits;
  const now = yield* Clock.currentTimeMillis;
  if (planAvailability(limits.outage(planId), now).out) return;
  const usage = yield* (yield* PlanUsages)
    .read({ id: planId })
    .pipe(Effect.timeoutOption("15 seconds"));
  if (Option.isNone(usage) || usage.value.status !== "read") return;
  for (const { name, scope, usedPercent, resetsAt } of usage.value.limits)
    if (usedPercent >= 100 && resetsAt !== undefined && Date.parse(resetsAt) > now)
      limits.report({
        planId,
        refused: true,
        limitId: `${name}${scope ? ` ${scope}` : ""}`,
        ...(scope ? { scope: scope.toLowerCase() } : null),
        resetsAt,
      });
});
