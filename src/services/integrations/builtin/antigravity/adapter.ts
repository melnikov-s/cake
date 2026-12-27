import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import type { CakeIntegration } from "../../../../integration-sdk";
import { AntigravityCli } from "./antigravity";
import { antigravityHistory, isPendingRef, loadConversation, pendingPrefix } from "./history";
import { planLimits } from "./plan-usage";
import { readUsage } from "./program";
import { AntigravitySession } from "./session";

export const antigravityId = "cake.antigravity";
const isUuid = Schema.is(Schema.String.check(Schema.isUUID()));

/** Runs sessions on the user's installed Antigravity CLI over ACP. See docs/development/integrations.md. */
export default function antigravity(env: NodeJS.ProcessEnv = process.env): CakeIntegration {
  const cli = new AntigravityCli(env);
  let dataDir: string | undefined;
  return {
    id: antigravityId,
    name: "Antigravity",
    capabilities: {
      tools: true,
      steer: true,
      queue: true,
      attachments: true,
      configure: true,
      receipts: true,
      recover: true,
    },
    initialize(host) {
      ({ dataDir } = host);
    },
    models: {
      catalog: (request) => cli.catalog(request?.refresh),
      async validate({ modelId, options }, _signal, catalog) {
        const { models } = catalog ?? (await cli.catalog());
        const model = models.find(({ id }) => id === modelId);
        if (modelId && !model)
          throw new Error(`Antigravity doesn’t offer ${modelId}. Choose another model.`);
        const effort = options?.effort;
        const levels = model?.options?.find(({ id }) => id === "effort")?.choices ?? [];
        if (effort !== undefined && !levels.some((level) => level === effort))
          throw new Error(`${model?.name ?? "This model"} doesn’t support that effort level.`);
      },
      inherit: async (parent) => parent,
    },
    history: antigravityHistory(env, () => dataDir),
    async planUsage(request) {
      const output = await readUsage(env, request?.signal);
      return output === undefined ? undefined : planLimits(output);
    },
    // Antigravity assigns its own session ID on session/new when the first message arrives.
    create: async ({ sessionId }) =>
      `${pendingPrefix}${isUuid(sessionId) ? sessionId : randomUUID()}`,
    async open(request) {
      const { nativeRef, dataDir: directory = dataDir } = request;
      const existing = !isPendingRef(nativeRef);
      const saved = await loadConversation(env, directory, nativeRef, existing);
      return new AntigravitySession(cli, request, saved, directory);
    },
  };
}
