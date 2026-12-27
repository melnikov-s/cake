import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { RuntimeRecoveryStorage } from "../../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import interactive from "../../../fixtures/interactive-integration";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

const configuration = {
  integration: "first-owner",
  provider: "fixture",
  modelId: "first-model",
  thinkingLevel: "off",
  fastMode: false,
} as const;

const refusingOwner = (failure: "open" | "submit" | "receipt" | "wrong-id"): CakeIntegration => ({
  id: configuration.integration,
  name: "First owner",
  capabilities: { recover: true, receipts: true },
  models: {
    async catalog() {
      return {
        providers: [{ id: "fixture", name: "Fixture", authenticated: true }],
        models: [{ id: configuration.modelId, name: "First", provider: "fixture" }],
      };
    },
  },
  async open() {
    if (failure === "open") throw new Error("Open refused");
    return {
      async snapshot() {
        return { messages: [], streaming: false };
      },
      async submit() {
        if (failure === "wrong-id") return "different-id";
        throw new Error("Input refused");
      },
      async receipt() {
        if (failure === "receipt") throw new Error("Receipt unavailable");
        return undefined;
      },
      async recover() {},
      async stop() {},
      async close() {},
    };
  },
});

const firstStart = Effect.scoped(
  Effect.gen(function* () {
    const { handle } = yield* openIntegrationSession({ configuration });
    yield* handle.prompt("once");
  }),
);

for (const failure of ["open", "submit"] as const) {
  it.effect(
    `can change ${failure === "open" ? "model" : "integration"} on the same ID after a refused ${failure}`,
    () =>
      Effect.gen(function* () {
        const root = yield* temporaryRoot;
        yield* inBackend(
          Effect.gen(function* () {
            const bindings = yield* SessionBindingStorage;
            const error = yield* Effect.flip(firstStart);
            expect(error).toMatchObject({
              message: failure === "open" ? "Open refused" : "Input refused",
            });
            expect(error).not.toMatchObject({ acceptanceUnknown: true });
            // Ordinary starts retain their binding. Only a rejected linked start opts into rollback.
            expect((yield* bindings.get(sessionId))?.integration).toBe(configuration.integration);
            if (failure === "submit")
              expect((yield* (yield* RuntimeRecoveryStorage).get(sessionId))?.inputs).toEqual([]);
            const { rollbackUnacceptedStart } = yield* CakeSessionRuntimes;
            if (!rollbackUnacceptedStart) throw new Error("Missing rollback");
            yield* rollbackUnacceptedStart(sessionId);
            expect(yield* bindings.list()).toEqual([]);
          }),
          root,
          refusingOwner(failure),
        );
        const retry =
          failure === "open" ? { ...interactive, id: configuration.integration } : interactive;
        yield* inBackend(
          Effect.gen(function* () {
            expect(yield* (yield* RuntimeRecoveryStorage).get(sessionId)).toBeUndefined();
            const bindings = yield* SessionBindingStorage;
            expect(yield* bindings.get(sessionId)).toBeUndefined();
            const session = yield* openIntegrationSession({
              configuration: { ...configuration, integration: retry.id, modelId: "fixture-model" },
            });
            expect((yield* session.ask("once")).answer).toBe("Ran once");
            const { parts } = yield* session.handle.snapshot();
            expect(
              parts.filter((part) => part.kind === "text" && part.role === "user"),
            ).toHaveLength(1);
            expect(yield* bindings.get(sessionId)).toMatchObject({
              integration: retry.id,
              configuration: { modelId: "fixture-model" },
            });
          }),
          root,
          retry,
        );
      }),
  );
}

for (const failure of ["receipt", "wrong-id"] as const) {
  it.effect(`does not classify ${failure} failure as a definite rejection`, () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const error = yield* inBackend(Effect.flip(firstStart), root, refusingOwner(failure));
      expect(error).toMatchObject({ acceptanceUnknown: true });
    }),
  );
}
