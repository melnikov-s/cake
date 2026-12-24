import { Effect, Layer } from "effect";
import type { CakeIntegration } from "../../../src/integration-sdk";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import {
  SessionBindingStorage,
  type SessionBinding,
} from "../../../src/services/storage/SessionBindingStorage";

export const instructions = "The chat's saved system prompt";
export const configuration = {
  provider: "test",
  modelId: "model",
  thinkingLevel: "off",
  fastMode: false,
} as const;

/** Pi and another integration, which copy a session by naming the copy. */
export const forkServices = (capabilities: CakeIntegration["capabilities"] = {}) => {
  const forks: unknown[] = [];
  const bindings = new Map<string, SessionBinding>();
  const integration = (id: string): CakeIntegration => ({
    id,
    name: id,
    capabilities: { fork: true, readOnlyFork: true, ...capabilities },
    open: () => Promise.reject(new Error("Do not open a session")),
    history: {
      inspect: async () => ({
        streaming: false,
        messages: [],
        parts: [
          { id: "last-row", kind: "text", role: "assistant", text: "Done", status: "complete" },
        ],
      }),
      fork: async ({ nativeRef }, workingDirectory, request) => {
        forks.push({ nativeRef, workingDirectory, ...request });
        return { nativeRef: `${nativeRef}-fork-${forks.length}` };
      },
    },
  });
  const registry = makeIntegrationRegistry(integration("pi"));
  const layer = Layer.mergeAll(
    Layer.effect(
      IntegrationRegistry,
      registry.register(integration("cake.other")).pipe(Effect.as(registry)),
    ),
    Layer.mock(SessionBindingStorage, {
      get: (sessionId) => Effect.sync(() => bindings.get(sessionId)),
      bind: (binding) => Effect.sync(() => void bindings.set(binding.sessionId, binding)),
    }),
  );
  return { forks, bindings, layer };
};
