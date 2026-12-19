import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { expect } from "vitest";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import { IntegrationSessionsLive } from "../../../../src/layers/IntegrationSessions";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import { makeSessionBindingStorageLive } from "../../../../src/services/storage/SessionBindingStorage";
import { options } from "../../helpers/piRuntimeFixture";

it.effect(
  "the production session service shares one owner, closes live leases on removal and restores the same native session on reinstall",
  () =>
    Effect.gen(function* () {
      const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const sessionId = "legacy:opaque:session";
      const registry = makeIntegrationRegistry({
        id: "pi",
        name: "Pi",
        async open() {
          throw new Error("Unexpected default");
        },
      });
      const opened: string[] = [];
      let created = 0,
        closed = 0;
      const plugin: CakeIntegration = {
        id: "test",
        name: "Test",
        async create() {
          created++;
          return "opaque://provider:one";
        },
        async open({ nativeRef, model }) {
          expect(model).toEqual({ provider: "shared", modelId: "same" });
          opened.push(nativeRef);
          return {
            async snapshot() {
              return { streaming: false, messages: [{ id: "1", role: "user", text: "original" }] };
            },
            async close() {
              closed++;
            },
            async submit() {},
            async stop() {},
          };
        },
        models: {
          async catalog() {
            return {
              providers: [{ id: "shared", name: "Shared" }],
              models: [{ provider: "shared", id: "same", name: "Same" }],
              defaults: { provider: "shared", modelId: "same" },
            };
          },
        },
      };
      yield* registry.register(plugin);
      const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
      const sessions = IntegrationSessionsLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(IntegrationRegistry, registry),
            Layer.mock(CakeSessionRuntimes, { hasTranscript: () => Effect.succeed(false) }),
            makeSessionBindingStorageLive(cwd).pipe(Layer.provide(platform)),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* CakeSessionRuntimes;
        expect(opened).toEqual([]);
        const config = {
          integration: "test",
          provider: "",
          modelId: "",
          thinkingLevel: "off" as const,
          fastMode: false,
        };
        const a = yield* service.acquire(
          options({ cwd, sessionId, newSession: true, initialConfiguration: config }),
        );
        const reopen = () => service.acquire(options({ cwd, sessionId }));
        const b = yield* reopen();
        expect((yield* b.snapshot()).sessionId).toBe(sessionId);
        expect(opened).toEqual(["opaque://provider:one"]);
        expect(
          (yield* Effect.flip(a.applyConfiguration({ ...config, integration: "pi" }))).message,
        ).toContain("changing");
        yield* registry.remove("test");
        expect(closed).toBe(1);
        expect((yield* Effect.flip(reopen())).message).toContain("unavailable");
        yield* registry.register(plugin);
        const restored = yield* reopen();
        expect((yield* restored.snapshot()).parts[0]).toMatchObject({ text: "original" });
        expect(opened).toEqual(["opaque://provider:one", "opaque://provider:one"]);
        expect(created).toBe(1);
      }).pipe(Effect.provide(sessions));
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);
