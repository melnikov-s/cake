import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import type { CakeIntegration } from "../../../src/integration-sdk";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { DurableChatImports } from "../../../src/services/cake-chats/DurableChatImports";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { makeChatMemoryStorageLive } from "../../../src/services/storage/ChatMemoryStorage";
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
    capabilities: { fork: true, readOnly: true, ...capabilities },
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
    DurableChatImports.layer,
    Layer.succeed(CakeChatConfiguration, {
      agentDirectory: "/cake/agent",
      location: { workingDirectory: "/home", sessionDirectory: "/cake/cake-chat" },
    }),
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

/** Everything a fork needs, for a chat that has no messages yet. */
export const emptyChatMemory = Layer.unwrap(
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-chat-memory-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  ).pipe(Effect.map((path) => Layer.merge(forkServices().layer, makeChatMemoryStorageLive(path)))),
);
