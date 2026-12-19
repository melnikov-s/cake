import queuedIntegration from "../../../fixtures/queued-integration";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import { Deferred, Effect, Layer, Scope, Stream } from "effect";
import type {
  CakeIntegration,
  IntegrationInput,
  IntegrationSnapshot,
} from "../../../../src/integration-sdk";
import { makeIntegrationRegistry } from "../../../../src/services/integrations/IntegrationRegistry";
import { openIntegrationSession } from "../../../../src/services/integrations/session";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { options } from "../../helpers/piRuntimeFixture";

const binding = {
  sessionId: "opaque:old:id",
  integrationId: "independent",
  nativeRef: "legacy:x:y",
};
const builtin: CakeIntegration = {
  id: "pi",
  name: "Pi",
  async open() {
    throw new Error("Unexpected Pi fallback");
  },
};

it.effect(
  "registry does not open on list, rejects duplicate identities and never substitutes the default for missing owners",
  () =>
    Effect.gen(function* () {
      const registry = makeIntegrationRegistry(builtin);
      const owner = { ...builtin, id: "independent", name: "Example" };
      const closed: string[] = [];
      yield* registry.onRemove((id) =>
        Effect.sync(() => {
          closed.push(id);
        }),
      );
      yield* registry.register(owner);
      expect((yield* registry.list()).map((row) => row.id)).toEqual(["pi", "independent"]);
      expect((yield* Effect.flip(registry.register(owner))).integration).toBe("independent");
      expect(yield* registry.get()).toBe(builtin);
      yield* registry.remove(owner.id);
      expect(closed).toEqual([owner.id]);
      expect((yield* Effect.flip(registry.get(owner.id))).integration).toBe(owner.id);
      yield* registry.register(owner);
      expect(yield* registry.get(owner.id)).toBe(owner);
    }),
);

it.effect(
  "a queue-less session holds a lease across admission, projects real output and acknowledges a deliberate stop once",
  () => {
    const pending: string[][] = [];
    return Effect.gen(function* () {
      const accepted: IntegrationInput[] = [];
      let state: IntegrationSnapshot = { messages: [], streaming: false };
      const stopped = yield* Deferred.make<string>();
      const released = yield* Deferred.make<void>();
      const integration: CakeIntegration = {
        id: "independent",
        name: "Example",
        async open(request) {
          expect(request.nativeRef).toBe("legacy:x:y");
          return {
            async snapshot() {
              return state;
            },
            async submit(input) {
              accepted.push(input);
              state = {
                streaming: true,
                messages: [{ id: "a", role: "assistant", text: "partial" }],
              };
              request.emit({ type: "snapshot", snapshot: state });
            },
            async stop() {
              state = { ...state, streaming: false };
              request.emit({ type: "snapshot", snapshot: state });
              for (const input of accepted)
                request.emit({ type: "settled", turnId: input.turnId, outcome: "aborted" });
            },
            async close() {},
          };
        },
      };
      const storage = yield* SessionBindingStorage;
      const scope = yield* Scope.Scope;
      const { handle } = yield* openIntegrationSession({
        integration,
        binding,
        storage,
        cleanupScope: scope,
        host: { resources: async () => ({ instructions: "test" }) },
        retain: () => Effect.addFinalizer(() => Deferred.succeed(released, undefined)),
        options: {
          ...options({ sessionId: binding.sessionId }),
          onTurnSettled: (event) =>
            Deferred.succeed(stopped, `${event.stop?.by}:${event.turnId}`).pipe(Effect.asVoid),
        },
      });
      expect((yield* Effect.flip(handle.steer("not supported"))).operation).toBe("steer");
      expect((yield* Effect.flip(handle.followUp("not supported"))).operation).toBe("queue");
      const id = yield* handle.prompt("hello");
      expect(accepted).toHaveLength(1);
      expect(yield* handle.currentTurnIds()).toEqual([id]);
      const first = yield* Stream.runHead(handle.updates);
      expect(first).toMatchObject({
        _tag: "Some",
        value: {
          _tag: "Snapshot",
          snapshot: {
            sessionId: binding.sessionId,
            integration: "independent",
            parts: [{ text: "partial", status: "streaming" }],
          },
        },
      });
      yield* handle.abort({ by: "user" });
      expect(yield* Deferred.await(stopped)).toBe(`user:${id}`);
      yield* Deferred.await(released);
      expect(yield* handle.currentTurnIds()).toEqual([]);
      expect(pending).toEqual([[id], []]);
    }).pipe(
      Effect.provide(
        Layer.mock(SessionBindingStorage, {
          get: () => Effect.succeed(undefined),
          updateMetadata: (_id, patch) =>
            Effect.sync(() => {
              if (patch.pendingTurns) pending.push(patch.pendingTurns.map((turn) => turn.turnId));
            }),
        }),
      ),
    );
  },
);

const host = { resources: async () => ({ instructions: "test" }) };
const metadata = Layer.mock(SessionBindingStorage, {
  get: () => Effect.succeed(undefined),
  updateMetadata: () => Effect.void,
});
it.effect(
  "an unrelated command extension cannot intercept the standard queue or duplicate submission after a lost acknowledgment",
  () =>
    Effect.gen(function* () {
      const inputs: IntegrationInput[] = [];
      const integration: CakeIntegration = {
        id: "independent",
        name: "Example",
        capabilities: { queue: true },
        async open() {
          return {
            extensions: ["foo"],
            async invoke() {
              throw new Error("Unrelated extension was invoked");
            },
            async snapshot() {
              return { messages: [], streaming: false };
            },
            async submit(input) {
              inputs.push(input);
              throw new Error("lost ack");
            },
            async receipt(id) {
              return inputs.some((row) => row.turnId === id) ? "pending" : undefined;
            },
            queue: {
              async list() {
                return inputs;
              },
              async remove() {
                inputs.splice(0, 1);
              },
            },
            async stop() {},
            async close() {},
          };
        },
      };
      const { handle } = yield* openIntegrationSession({
        integration,
        binding,
        storage: yield* SessionBindingStorage,
        cleanupScope: yield* Scope.Scope,
        host,
        retain: () => Effect.void,
        options: options(),
      });
      const id = yield* handle.followUp("queued");
      expect(yield* handle.listQueuedMessages()).toEqual({ steering: [], followUp: ["queued"] });
      expect((yield* handle.pendingMessages()).items[0]?.turnId).toBe(id);
      yield* handle.submit({
        turnId: id,
        text: "queued",
        delivery: "follow-up",
        attachments: [],
        markdown: false,
      });
      expect(inputs).toHaveLength(1);
      expect(yield* handle.removeQueuedMessage(id)).toEqual({ steering: [], followUp: [] });
    }).pipe(Effect.provide(metadata)),
);

it.effect(
  "a headless subscription settles and releases a restored turn without a second submit",
  () => {
    const turnId = crypto.randomUUID();
    const state = { messages: [], streaming: true, activeTurnIds: [turnId] };
    const storage = Layer.mock(SessionBindingStorage, {
      get: () =>
        Effect.succeed({
          sessionId: binding.sessionId,
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          createdAt: 1,
          integration: binding.integrationId,
          nativeRef: binding.nativeRef,
          pendingTurns: [{ turnId }],
        }),
      updateMetadata: () => Effect.void,
    });
    return Effect.gen(function* () {
      const result = yield* Deferred.make<string>();
      const released = yield* Deferred.make<void>();
      let complete = () => {};
      const ready = new Promise<void>((resolve) => {
        complete = resolve;
      });
      const integration: CakeIntegration = {
        id: "independent",
        name: "Example",
        async open() {
          return {
            async snapshot() {
              return state;
            },
            async submit() {
              throw new Error("Unexpected replay");
            },
            async *observe() {
              yield { type: "snapshot", snapshot: state };
              await ready;
              state.activeTurnIds.length = 0;
              state.streaming = false;
              yield { type: "settled", turnId, outcome: "complete", result: "received" };
            },
            async stop() {},
            async close() {},
          };
        },
      };
      const open = yield* openIntegrationSession({
        integration,
        binding,
        storage: yield* SessionBindingStorage,
        cleanupScope: yield* Scope.Scope,
        host,
        retain: () => Effect.addFinalizer(() => Deferred.succeed(released, undefined)),
        options: {
          ...options(),
          onTurnSettled: (event) =>
            Deferred.succeed(result, event.result?.text ?? "").pipe(Effect.asVoid),
        },
      });
      yield* open.adopt();
      expect(open.status().streaming).toBe(true);
      expect(open.executing()).toEqual([turnId]);
      complete();
      expect(yield* Deferred.await(result)).toBe("received");
      yield* Deferred.await(released);
      expect(open.active()).toEqual([]);
      expect(open.status()).toMatchObject({ pending: false, streaming: false });
    }).pipe(Effect.provide(storage));
  },
);

it.effect(
  "a public-only queued owner publishes edits and delivers queued and direct steering through updates",
  () =>
    Effect.gen(function* () {
      const { handle } = yield* openIntegrationSession({
        integration: queuedIntegration,
        binding: { ...binding, integrationId: queuedIntegration.id },
        storage: yield* SessionBindingStorage,
        cleanupScope: yield* Scope.Scope,
        host,
        retain: () => Effect.void,
        options: options(),
      });
      const subscribed = yield* Deferred.make<void>();
      const edited = yield* Deferred.make<void>();
      const output = yield* Deferred.make<void>();
      yield* handle.updates.pipe(
        Stream.runForEach((update) =>
          Effect.gen(function* () {
            if (update._tag === "Snapshot") {
              yield* Deferred.succeed(subscribed, undefined);
              return;
            }
            if (update.event.type !== "snapshot-updated") return;
            for (const part of update.event.snapshot.parts) {
              if (part.kind !== "text") continue;
              if (part.deliveryState === "queued" && part.text === "edited")
                yield* Deferred.succeed(edited, undefined);
              if (part.role === "assistant" && part.text === "direct")
                yield* Deferred.succeed(output, undefined);
            }
          }),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      const id = yield* handle.followUp("queued");
      expect(yield* handle.snapshot()).toMatchObject({
        integrationCapabilities: { queueEdit: true, queueSteer: true, queueSendNow: false },
        parts: [{ id, text: "queued", queuedInput: { turnId: id, itemId: id } }],
      });
      yield* handle.updateQueuedMessage(id, "edited");
      yield* Deferred.await(edited);
      yield* handle.setQueuePaused(true);
      expect((yield* handle.snapshot()).queuePaused).toBe(true);
      yield* handle.setQueuePaused(false);
      yield* handle.steerQueuedMessage(id);
      const next = yield* handle.steer("direct");
      yield* Deferred.await(output);
      expect(yield* handle.snapshot()).toMatchObject({
        parts: [
          { text: "edited", responseToTurnIds: [id] },
          { text: "direct", responseToTurnIds: [next] },
        ],
      });
      expect(yield* handle.listQueuedMessages()).toEqual({ followUp: [], steering: [] });
    }).pipe(Effect.provide(metadata)),
);

it.effect("a disconnect requests eviction instead of leaving a dead cached lease", () =>
  Effect.gen(function* () {
    const removed = yield* Deferred.make<void>();
    const integration: CakeIntegration = {
      id: "independent",
      name: "Example",
      async open(request) {
        request.emit({ type: "disconnected", message: "transport closed" });
        return {
          async snapshot() {
            return { messages: [], streaming: false };
          },
          async submit() {},
          async stop() {},
          async close() {},
        };
      },
    };
    yield* openIntegrationSession({
      integration,
      binding,
      storage: yield* SessionBindingStorage,
      cleanupScope: yield* Scope.Scope,
      host,
      retain: () => Effect.void,
      disconnect: Deferred.succeed(removed, undefined).pipe(Effect.asVoid),
      options: options(),
    });
    yield* Deferred.await(removed);
  }).pipe(Effect.provide(metadata)),
);
