import { Effect } from "effect";
import type { PlanUsageSource } from "../../contracts/models/plan-usage";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { PiModels } from "../../services/pi/PiModels";

/**
 * Codex runs through Pi, and OpenAI documents no way to read its usage there. Its guidelines say
 * to link to this page: https://developers.openai.com/siwc/ui-ux-guidelines
 */
const codex: PlanUsageSource = {
  id: "openai-codex",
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
  if (models.some(({ provider, authenticated }) => provider === codex.id && authenticated))
    sources.push(codex);
  return sources;
});
