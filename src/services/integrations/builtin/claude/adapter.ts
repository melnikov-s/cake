import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import type { CakeIntegration, IntegrationCatalog } from "../../../../integration-sdk";
import { ClaudeCode, notOffered, slashCommands } from "./claude";
import { claudeHistory, loadConversation } from "./history";
import { ClaudeSession } from "./session";
import { skillPlugins } from "./skill-plugins";
import { claudeTokenUsage } from "./token-usage";

export const claudeId = "cake.claude";
const isUuid = Schema.is(Schema.String.check(Schema.isUUID()));

/** Runs sessions on the user's installed Claude Code. See docs/development/integrations.md. */
export default function claude(env: NodeJS.ProcessEnv = process.env): CakeIntegration {
  const program = new ClaudeCode(env);
  let dataDir: string | undefined;
  return {
    id: claudeId,
    name: "Claude",
    capabilities: {
      tools: true,
      steer: true,
      queue: true,
      fork: true,
      readOnly: true,
      onlyHostTools: true,
      attachments: true,
      configure: true,
      receipts: true,
      recover: true,
      toolPrune: true,
    },
    initialize(host) {
      ({ dataDir } = host);
    },
    models: {
      catalog: (request) => program.catalog(request),
      async validate({ modelId, options }, _signal, catalog) {
        const effort = options?.effort;
        const problem = ({ models }: IntegrationCatalog) => {
          const model = models.find(({ id }) => id === modelId);
          if (modelId && !model) return notOffered(modelId);
          const levels = model?.options?.find(({ id }) => id === "effort")?.choices ?? [];
          return effort !== undefined && !levels.some((level) => level === effort)
            ? new Error(`${model?.name ?? "This model"} doesn’t support that effort level.`)
            : undefined;
        };
        if (catalog && !problem(catalog)) return;
        // The given list can be older than the model or effort.
        const refused = problem(await program.catalog());
        if (refused) throw refused;
      },
      inherit: async (parent) => parent,
    },
    history: {
      ...claudeHistory(env, () => dataDir),
      fork: ({ nativeRef }, _workingDirectory, { messageId, title }) =>
        program.fork(nativeRef, messageId, title, dataDir),
    },
    planUsage: (request) => program.planUsage(request?.signal),
    tokenUsage: (request) => claudeTokenUsage(env, dataDir, request),
    reportsPlanLimits: true,
    // Claude Code creates the conversation when the first message arrives.
    create: async ({ sessionId }) => (isUuid(sessionId) ? sessionId : randomUUID()),
    async commands({ workingDirectory, skills }) {
      const plugins = await skillPlugins(env, dataDir, workingDirectory, skills);
      return slashCommands(await program.report(workingDirectory, { plugins }));
    },
    async open(request) {
      const { sessionId, nativeRef, dataDir: directory = dataDir } = request;
      // A session that Cake created uses Cake's own ID.
      const existing = isUuid(sessionId) && nativeRef !== sessionId;
      const saved = await loadConversation(env, directory, nativeRef, existing);
      return new ClaudeSession(program, request, saved, directory);
    },
  };
}
