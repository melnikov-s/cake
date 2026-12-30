import type { CakeIntegration } from "../../../../integration-sdk";
import { tmpdir } from "node:os";
import { history, pending } from "./history";
import { codexImages } from "./image-generation";
import { codexModels } from "./models";
import { CodexSession } from "./session";

export default function codex(env: NodeJS.ProcessEnv = process.env): CakeIntegration {
  let directory: string | undefined;
  return {
    id: "cake.codex",
    name: "Codex",
    capabilities: {
      tools: true,
      onlyHostTools: true,
      attachments: true,
      queue: true,
      steer: true,
      configure: true,
      receipts: true,
      recover: true,
    },
    initialize: ({ dataDir }) => {
      directory = dataDir;
    },
    models: codexModels(env),
    images: codexImages(env, () => directory ?? tmpdir()),
    history: history(env, () => directory),
    create: async ({ sessionId }) => pending + sessionId,
    async open(request) {
      const session = new CodexSession(env, request, request.dataDir ?? directory);
      try {
        return await session.open();
      } catch (error) {
        await session.close();
        throw error;
      }
    },
  };
}
