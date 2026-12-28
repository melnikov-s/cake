import { Effect } from "effect";
import type { AgentPlanUsage, PlanUsageSource } from "../../contracts/models/plan-usage";
import { PlanUsages } from "../../services/integrations/PlanUsages";
import { codexId } from "../../services/integrations/codex-usage";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { PiModels } from "../../services/pi/PiModels";

/**
 * Codex also runs through Pi, and OpenAI documents no way to read its usage there. Its own program can
 * tell, where the user has it. Otherwise its guidelines say to link to this page:
 * https://developers.openai.com/siwc/ui-ux-guidelines
 */
const codex: PlanUsageSource = {
  id: codexId,
  name: "Codex",
  page: "https://chatgpt.com/settings/usage",
};

/** What can show plan usage now. Asks no provider. */
export const planUsageSources = Effect.fn("PlanUsage.sources")(function* () {
  const registry = yield* IntegrationRegistry;
  const sources: PlanUsageSource[] = [];
  for (const { id, name } of yield* registry.list()) {
    const integration = yield* registry.get(id).pipe(Effect.option);
    if (integration._tag === "Some" && integration.value.planUsage) sources.push({ id, name });
  }
  const models = yield* (yield* PiModels).list();
  if (
    (yield* registry.has("cake.codex")) ||
    models.some(({ provider, authenticated }) => provider === codex.id && authenticated)
  )
    sources.push(codex);
  return sources;
});

/** Every plan in one answer, from the same reads as the view. A recent answer is always reused. */
export const readPlanUsages = Effect.fn("PlanUsage.readAll")(function* () {
  const usages = yield* PlanUsages;
  const plans = yield* Effect.forEach(
    yield* planUsageSources(),
    ({ id, name, page }) =>
      Effect.map(usages.read({ id }), (usage): AgentPlanUsage[] => {
        if (usage.status === "none") return [];
        const plan = { id, name, readAt: new Date(usage.readAt).toISOString() };
        if (usage.status === "unavailable")
          return [{ ...plan, status: "unavailable", reason: usage.reason, ...(page && { page }) }];
        const { limits, account } = usage;
        // Without the account's name, which would end up in transcripts.
        return [{ ...plan, status: "read", limits, ...(account && { note: account.note }) }];
      }),
    { concurrency: "unbounded" },
  );
  return plans.flat();
});
