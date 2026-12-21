import { makeIntegrationStorageLive } from "../../helpers/integrationStorage";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Layer, Queue, Stream } from "effect";
import { expect } from "vitest";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import { IntegrationSessionsLive } from "../../../../src/layers/IntegrationSessions";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import {
  SessionBindingError,
  SessionBindingStorage,
} from "../../../../src/services/storage/SessionBindingStorage";
import { makeRuntimeRecoveryStorageTestLayer, options } from "../../helpers/piRuntimeFixture";

it.effect.each(["live", "disconnected"] as const)(
  "retires only the unconsumed queue of a %s integration owner",
  (owner) =>
    Effect.gen(function* () {
      const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const registry = makeIntegrationRegistry({
        id: "pi",
        name: "Pi",
        async open() {
          throw new Error("Do not open Pi");
        },
      });
      const opts = options({ cwd, sessionId: "owned" });
      const target = {
        sessionId: "owned",
        workingDirectory: cwd,
        sessionDirectory: opts.runtime.sessionDir,
      };
      const turnId = "10000000-0000-4000-8000-000000000001";
      const queued = {
        turnId,
        text: encodeCrossSessionMessage("Exact queued text", {
          version: 1,
          messageId: turnId,
          threadId: "10000000-0000-4000-8000-000000000002",
          sequence: 1,
          expectsResponse: false,
          sender: { sessionId: "sender", title: "Sender", kind: "project-session" },
        }),
        delivery: "follow-up" as const,
      };
      const pending = [{ turnId }, { turnId: "old-unknown-receipt" }];
      const canceledReceipts = new Set<string>();
      let items = [queued];
      let executing: readonly string[] = ["executing"];
      let failSave = false;
      yield* registry.register({
        id: "test",
        name: "Test",
        capabilities: { queue: true },
        async open({ nativeRef }) {
          expect(nativeRef).toBe("opaque://owned");
          return {
            async snapshot() {
              return { messages: [], streaming: false, activeTurnIds: executing };
            },
            async submit() {
              throw new Error("Do not admit during Resolve");
            },
            async stop() {
              throw new Error("Do not Stop during Resolve");
            },
            async close() {},
            async receipt(id) {
              return canceledReceipts.has(id) ? "canceled" : undefined;
            },
            queue: {
              async list() {
                return items;
              },
              async remove(turnId) {
                if (items.some((item) => item.turnId === turnId)) canceledReceipts.add(turnId);
                items = items.filter((item) => item.turnId !== turnId);
              },
            },
          };
        },
      });
      const disk = makeIntegrationStorageLive(cwd);
      yield* Effect.gen(function* () {
        const storage = yield* SessionBindingStorage;
        yield* storage.bind({
          ...target,
          integration: "test",
          nativeRef: "opaque://owned",
          createdAt: 0,
          pendingTurns: pending,
        });
        const service = IntegrationSessionsLive.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(IntegrationRegistry, registry),
              Layer.mock(CakeSessionRuntimes, {
                prepareResolution: () => Effect.succeed({ withdraw: (authorize) => authorize }),
              }),
              makeRuntimeRecoveryStorageTestLayer(),
              Layer.succeed(SessionBindingStorage, {
                ...storage,
                updateMetadata: (id, patch) =>
                  failSave && patch.withdrawnInputs
                    ? Effect.fail(
                        new SessionBindingError({
                          operation: "write",
                          message: "Injected write failure",
                        }),
                      )
                    : storage.updateMetadata(id, patch),
              }),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const runtimes = yield* CakeSessionRuntimes;
          if (owner === "live") yield* runtimes.acquire(opts);
          const receipts: Array<{ sessionId: string; ids: readonly string[] }> = [];
          const withdraw = Effect.gen(function* () {
            const prepared = yield* runtimes.prepareResolution([target]);
            yield* prepared.withdraw(Effect.void, {
              canceled: (sessionId, inputs) =>
                Effect.sync(() => {
                  receipts.push({ sessionId, ids: inputs.map((input) => input.turnId) });
                }),
              settled: () => Effect.die("The integration did not return a settled answer"),
            });
          }).pipe(Effect.scoped);
          expect((yield* Effect.flip(withdraw)).reason).toBe("resolution-blocked");
          expect(items).toEqual([queued]);
          executing = [];
          failSave = true;
          expect((yield* Effect.flip(withdraw)).message).toContain("Injected write failure");
          expect(items).toEqual([queued]);
          expect(receipts).toEqual([]);
          failSave = false;
          yield* withdraw;
          expect(items).toEqual([]);
          expect((yield* storage.get(target.sessionId))?.withdrawnInputs).toEqual([queued]);
          expect(receipts).toEqual([{ sessionId: target.sessionId, ids: [turnId] }]);
        }).pipe(Effect.provide(service));
      }).pipe(Effect.provide(disk));
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);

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
            makeRuntimeRecoveryStorageTestLayer(),
            makeIntegrationStorageLive(cwd).pipe(Layer.provide(platform)),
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

it.effect(
  "an in-place update keeps the binding available, reconnects live observers to the new instance and disposes the old one",
  () =>
    Effect.gen(function* () {
      const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const sessionId = "updated-session";
      const registry = makeIntegrationRegistry({
        id: "pi",
        name: "Pi",
        async open() {
          throw new Error("Unexpected default");
        },
      });
      const calls: string[] = [];
      const version = (name: string): CakeIntegration => ({
        id: "test",
        name,
        async open({ nativeRef }) {
          calls.push(`open ${name} ${nativeRef}`);
          return {
            async snapshot() {
              return { streaming: false, messages: [{ id: "1", role: "user", text: name }] };
            },
            async close() {
              calls.push(`close ${name}`);
            },
            async submit() {},
            async stop() {},
          };
        },
        async dispose() {
          calls.push(`dispose ${name}`);
        },
      });
      yield* registry.register(version("v1"));
      const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
      const sessions = IntegrationSessionsLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(IntegrationRegistry, registry),
            Layer.mock(CakeSessionRuntimes, { hasTranscript: () => Effect.succeed(false) }),
            makeRuntimeRecoveryStorageTestLayer(),
            makeIntegrationStorageLive(cwd).pipe(Layer.provide(platform)),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* CakeSessionRuntimes;
        const initialConfiguration = {
          integration: "test",
          provider: "",
          modelId: "",
          thinkingLevel: "off" as const,
          fastMode: false,
        };
        const handle = yield* service.acquire(
          options({ cwd, sessionId, newSession: true, initialConfiguration }),
        );
        const received = yield* Queue.unbounded<string>();
        const observer = yield* handle.updates.pipe(
          Stream.runForEach((update) => Queue.offer(received, update._tag)),
          Effect.forkScoped,
        );
        expect(yield* Queue.take(received)).toBe("Snapshot");
        expect(yield* registry.activeSessions("test")).toBe(1);
        const availability: boolean[] = [];
        yield* registry.attachSessions({
          count: () => 0,
          close: (id) =>
            registry.has(id).pipe(
              Effect.map((has) => {
                availability.push(has);
              }),
            ),
        });

        yield* registry.replace(version("v2"));
        // The observer ends cleanly (no failure) so the renderer simply re-observes.
        yield* Fiber.join(observer);
        expect(availability).toEqual([true]);
        expect(yield* registry.has("test")).toBe(true);
        expect(yield* registry.activeSessions("test")).toBe(0);
        expect(calls).toEqual([`open v1 ${sessionId}`, "close v1", "dispose v1"]);

        const reconnected = yield* service.acquire(options({ cwd, sessionId }));
        expect((yield* reconnected.snapshot()).parts[0]).toMatchObject({ text: "v2" });
        expect(calls.at(-1)).toBe(`open v2 ${sessionId}`);
      }).pipe(Effect.provide(sessions));
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);
