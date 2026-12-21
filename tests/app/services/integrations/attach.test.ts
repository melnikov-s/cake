import { makeIntegrationStorageLive } from "../../helpers/integrationStorage";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { expect } from "vitest";
import type { CakeIntegration, IntegrationSnapshot } from "../../../../src/integration-sdk";
import { IntegrationSessionsLive } from "../../../../src/layers/IntegrationSessions";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { makeRuntimeRecoveryStorageTestLayer } from "../../helpers/piRuntimeFixture";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const snapshot: IntegrationSnapshot = {
  streaming: false,
  title: "Fix the flaky upload test",
  model: { provider: "openai", modelId: "gpt-5" },
  messages: [
    { id: "1", role: "user", text: "Why does upload fail?", timestamp: 1_700_000_000_000.4 },
    { id: "2", role: "assistant", text: "A race.", timestamp: 1_700_000_100_000 },
  ],
};

const harness = (plugin: CakeIntegration) =>
  Effect.gen(function* () {
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const registry = makeIntegrationRegistry({
      id: "pi",
      name: "Pi",
      async open() {
        throw new Error("Do not open Pi");
      },
    });
    yield* registry.register(plugin);
    const storage = makeIntegrationStorageLive(cwd).pipe(Layer.provide(platform));
    const layer = Layer.merge(
      IntegrationSessionsLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(IntegrationRegistry, registry),
            Layer.mock(CakeSessionRuntimes, { hasTranscript: () => Effect.succeed(false) }),
            makeRuntimeRecoveryStorageTestLayer(),
            storage,
          ),
        ),
      ),
      storage,
    );
    const request = (nativeRef: string, integration = plugin.id) => ({
      integration,
      nativeRef,
      workingDirectory: cwd,
      sessionDirectory: `${cwd}/sessions`,
    });
    return { cwd, layer, request };
  });

const noLiveClient = {
  async open(): Promise<never> {
    throw new Error("Attach must not open a live client");
  },
};

it.effect(
  "attaches a known reference by cold inspect, seeds sidebar metadata and reuses the session on repeat",
  () =>
    Effect.gen(function* () {
      const inspected: unknown[] = [];
      const { cwd, layer, request } = yield* harness({
        id: "ext",
        name: "External",
        ...noLiveClient,
        history: {
          async inspect(binding, workingDirectory) {
            inspected.push({ ...binding, workingDirectory });
            return binding.nativeRef === "thread_1" ? snapshot : undefined;
          },
        },
      });
      yield* Effect.gen(function* () {
        const runtimes = yield* CakeSessionRuntimes;
        const first = yield* runtimes.attach!(request("thread_1"));
        expect(first.attached).toBe(true);
        expect(inspected).toEqual([
          {
            sessionId: first.sessionId,
            integrationId: "ext",
            nativeRef: "thread_1",
            workingDirectory: cwd,
          },
        ]);
        const binding = yield* (yield* SessionBindingStorage).get(first.sessionId);
        expect(binding).toEqual({
          sessionId: first.sessionId,
          integration: "ext",
          nativeRef: "thread_1",
          workingDirectory: cwd,
          sessionDirectory: `${cwd}/sessions`,
          name: "Fix the flaky upload test",
          messageCount: 2,
          createdAt: 1_700_000_000_000,
          modifiedAt: 1_700_000_100_000,
          configuration: {
            integration: "ext",
            provider: "openai",
            modelId: "gpt-5",
            thinkingLevel: "off",
            fastMode: false,
          },
        });

        // A repeat attach reuses the binding without inspecting again.
        expect(yield* runtimes.attach!(request("thread_1"))).toEqual({
          sessionId: first.sessionId,
          attached: false,
        });
        expect(inspected).toHaveLength(1);
        // A resolved (restorable) session still owns its reference; only deletion frees it.
        const storage = yield* SessionBindingStorage;
        yield* storage.markDeleted(first.sessionId);
        const reattached = yield* runtimes.attach!(request("thread_1"));
        expect(reattached.attached).toBe(true);
        expect(reattached.sessionId).not.toBe(first.sessionId);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(platform)),
);

it.effect("rejects unknown references, integrations without history, and Pi", () =>
  Effect.gen(function* () {
    const known = yield* harness({
      id: "ext",
      name: "External",
      ...noLiveClient,
      history: { inspect: async () => undefined },
    });
    yield* Effect.gen(function* () {
      const runtimes = yield* CakeSessionRuntimes;
      const missing = yield* Effect.flip(runtimes.attach!(known.request("nope")));
      expect(missing.message).toBe("External has no session nope in this project");
      expect(yield* (yield* SessionBindingStorage).list()).toEqual([]);
      const pi = yield* Effect.flip(runtimes.attach!(known.request("nope", "pi")));
      expect(pi.message).toContain("installed custom integration");
    }).pipe(Effect.provide(known.layer));

    const historyless = yield* harness({ id: "bare", name: "Bare", ...noLiveClient });
    yield* Effect.gen(function* () {
      const runtimes = yield* CakeSessionRuntimes;
      const error = yield* Effect.flip(runtimes.attach!(historyless.request("thread_1")));
      expect(error.message).toContain("does not implement history.inspect");
      expect(yield* (yield* SessionBindingStorage).list()).toEqual([]);
    }).pipe(Effect.provide(historyless.layer));
  }).pipe(Effect.provide(platform)),
);
