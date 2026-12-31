import queuedIntegration from "../../../fixtures/queued-integration";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import { Deferred, Effect, Layer, Queue, type Schema, Scope, Stream, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type {
  CakeIntegration,
  IntegrationInput,
  IntegrationEvent,
  IntegrationPart,
  IntegrationSnapshot,
} from "../../../../src/integration-sdk";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import { makeIntegrationRegistry } from "../../../../src/services/integrations/IntegrationRegistry";
import {
  integrationMessages,
  projectActivity,
  projectSnapshot,
} from "../../../../src/services/integrations/projection";
import { openIntegrationSession } from "../../../../src/services/integrations/session";
import type { SessionRuntimeUpdate as CakeSessionUpdate } from "../../../../src/services/integrations/CakeSessionRuntimes";
import {
  RuntimeRecoveryStorageError,
  type RuntimeRecoveryRecord,
} from "../../../../src/services/storage/RuntimeRecoveryStorage";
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
      yield* registry.attachSessions({
        count: (id) => (id === owner.id ? 2 : 0),
        close: (id) =>
          Effect.sync(() => {
            closed.push(id);
          }),
      });
      yield* registry.register(owner);
      expect(yield* registry.activeSessions(owner.id)).toBe(2);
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
      const id = yield* handle.submit({
        turnId: crypto.randomUUID(),
        delivery: "prompt",
        text: "hello\n\napplication context",
        attachments: [],
        markdown: false,
        internal: {
          _tag: "UserWithReminders",
          notices: [],
          userText: "hello",
          text: "hello\n\napplication context",
        },
      });
      expect(accepted).toMatchObject([
        { text: "hello\n\napplication context", displayText: "hello" },
      ]);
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
it.effect(
  "closing a session interrupts its pending SDK save and rejects later native ref changes",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      let calls = 0;
      const storage = Layer.mock(SessionBindingStorage, {
        get: () => Effect.succeed(undefined),
        updateMetadata: () => Effect.void,
        replaceNativeRef: () => {
          calls++;
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          );
        },
      });
      const sdk = Promise.withResolvers<(next: string) => Promise<void>>();
      const pending = yield* Effect.gen(function* () {
        yield* openIntegrationSession({
          binding,
          host,
          options: options(),
          storage: yield* SessionBindingStorage,
          cleanupScope: yield* Scope.Scope,
          retain: () => Effect.void,
          integration: {
            id: "independent",
            name: "test",
            async open(request) {
              sdk.resolve(request.replaceNativeRef!);
              return {
                async snapshot() {
                  return { messages: [], streaming: false };
                },
                async submit() {
                  throw new Error("Unexpected submit");
                },
                async close() {},
                async stop() {},
              };
            },
          },
        });
        const replace = yield* Effect.promise(() => sdk.promise);
        const save = replace("one").then(
          () => false,
          () => true,
        );
        yield* Deferred.await(started);
        return { save, replace };
      }).pipe(Effect.scoped, Effect.provide(storage));
      yield* Deferred.await(interrupted);
      expect(yield* Effect.promise(() => pending.save)).toBe(true);
      yield* Effect.promise(() => expect(pending.replace("two")).rejects.toThrow());
      expect(calls).toBe(1);
    }),
);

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

it.effect.each(["streaming", "snapshot"] as const)(
  "tells windows that work ended, even if the session was read before its %s event",
  (type) =>
    Effect.gen(function* () {
      let state: IntegrationSnapshot = { messages: [], streaming: true };
      let emit: (event: IntegrationEvent) => void = () => {};
      const { handle } = yield* openIntegrationSession({
        integration: {
          id: "independent",
          name: "Example",
          async open(request) {
            emit = request.emit;
            return {
              snapshot: async () => state,
              async submit() {},
              async stop() {},
              async close() {},
            };
          },
        },
        binding,
        storage: yield* SessionBindingStorage,
        cleanupScope: yield* Scope.Scope,
        host,
        retain: () => Effect.void,
        options: options(),
      });
      const subscribed = yield* Deferred.make<void>();
      const window = yield* handle.lifecycle.pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.takeUntil((event) => "streaming" in event && !event.streaming),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);
      state = { messages: [], streaming: false };
      expect((yield* handle.snapshot()).streaming).toBe(false);
      emit(type === "snapshot" ? { type, snapshot: state } : { type, streaming: false });
      expect(yield* Fiber.join(window)).toMatchObject([
        { _tag: "Runtime", streaming: true },
        { _tag: "StreamingChanged", streaming: false },
      ]);
    }).pipe(Effect.provide(metadata)),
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
      const id = yield* handle.submit({
        turnId: crypto.randomUUID(),
        delivery: "follow-up",
        text: "queued\n\napplication context",
        attachments: [],
        markdown: false,
        internal: {
          _tag: "UserWithReminders",
          notices: [],
          text: "queued\n\napplication context",
          userText: "queued",
        },
      });
      expect(yield* handle.listQueuedMessages()).toEqual({ followUp: ["queued"], steering: [] });
      expect(yield* handle.snapshot()).toMatchObject({
        integrationCapabilities: { queueEdit: true, queueSteer: true, queueSendNow: false },
        parts: [{ id: `queue:${id}`, text: "queued", queuedInput: { turnId: id, itemId: id } }],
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

it("renders typed parts once and reserves Cake actions and companion registration for the host", () => {
  const text = {
    kind: "text" as const,
    id: "out",
    role: "assistant" as const,
    status: "complete" as const,
    text: "ready",
    responseToTurnIds: ["input"],
  };
  const tool = {
    kind: "tool" as const,
    id: "call",
    name: "apply",
    input: "{}",
    state: "success" as const,
    artifactId: "forged",
    diff: "@@ -1 +1 @@\n-old\n+new",
  };
  const extensionUi = {
    statuses: [{ key: "job", text: "Done" }],
    companions: [
      {
        id: "plugin",
        name: "Plugin",
        slot: "composer.above",
        moduleUrl: "file:///untrusted",
        actions: [],
        state: null,
      },
    ],
  };
  const state = {
    streaming: false,
    parts: [tool, text],
    messages: [{ id: "out", role: "assistant" as const, text: "ready" }],
    extensionUi,
    presentation: { sessionFile: "/invalid", parts: [] },
  };
  const rendered = projectSnapshot(binding, state);
  expect(rendered.parts).toEqual([
    { kind: "tool", id: "call", name: "apply", input: "{}", state: "success", diff: tool.diff },
    text,
  ]);
  expect(rendered.extensionUi).toEqual({ statuses: extensionUi.statuses });
  expect(rendered.sessionFile).toBe("");
  expect(integrationMessages({ ...state, messages: [] })).toEqual([
    { id: "out", role: "assistant", text: "ready", turnId: "input" },
  ]);
});

it.effect(
  "a public-only session updates a nested tool, image, usage and status in place and reopens its native view",
  () =>
    Effect.gen(function* () {
      const usage = {
        tokens: { input: 4, output: 3, cacheRead: 1, cacheWrite: 0, total: 8 },
        cost: 0.01,
      };
      const initial: IntegrationPart = {
        kind: "tool",
        id: "t",
        state: "running",
        input: '{"file":"x"}',
        name: "preview",
      };
      const done: IntegrationPart = {
        ...initial,
        state: "success",
        outputContent: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
        nestedCalls: {
          calls: [
            {
              id: "nested",
              name: "read",
              input: "{}",
              state: "success",
              outputAvailability: "live",
              output: "text",
            },
          ],
          complete: true,
        },
      };
      let state: IntegrationSnapshot = {
        messages: [],
        streaming: true,
        parts: [initial],
        cursor: "unsupported",
      };
      let emit: (event: IntegrationEvent) => void = () => {
        throw new Error("Not open");
      };
      const integration: CakeIntegration = {
        id: binding.integrationId,
        name: "Typed",
        async open(request) {
          emit = request.emit;
          return {
            async snapshot() {
              return state;
            },
            async stop() {},
            async submit() {},
            async close() {},
          };
        },
      };
      const storage = yield* SessionBindingStorage;
      const cleanupScope = yield* Scope.Scope;
      const open = () =>
        openIntegrationSession({
          integration,
          binding,
          storage,
          cleanupScope,
          host,
          retain: () => Effect.void,
          options: options(),
        });
      const first = yield* Deferred.make<void>();
      const transient: IntegrationPart = {
        kind: "notice",
        id: "working",
        tone: "info",
        title: "Working",
      };
      const streamed = yield* Effect.scoped(
        Effect.gen(function* () {
          const { handle } = yield* open();
          expect((yield* handle.snapshot()).historyCursor).toBeUndefined();
          const updates = yield* handle.updates.pipe(
            Stream.tap((update) =>
              update._tag === "Snapshot" ? Deferred.succeed(first, undefined) : Effect.void,
            ),
            Stream.take(7),
            Stream.runCollect,
            Effect.forkScoped,
          );
          yield* Deferred.await(first);
          emit({ type: "part-updated", part: transient });
          emit({ type: "part-updated", part: done });
          emit({ type: "part-removed", partId: "working" });
          emit({ type: "usage-updated", usage });
          emit({ type: "extension-ui", event: { kind: "status", key: "job", text: "Done" } });
          state = {
            messages: [],
            streaming: false,
            parts: [done],
            usage,
            extensionUi: { statuses: [{ key: "job", text: "Done" }] },
          };
          emit({ type: "streaming", streaming: false });
          return yield* Fiber.join(updates);
        }),
      );
      expect(streamed).toMatchObject([
        { _tag: "Snapshot", snapshot: { parts: [initial] } },
        { event: { type: "part-updated", part: transient } },
        { event: { type: "part-updated", sessionId: binding.sessionId, part: done } },
        { event: { type: "part-removed", partId: "working" } },
        { event: { type: "usage-updated", usage } },
        { event: { type: "extension-ui", event: { key: "job", text: "Done" } } },
        { event: { type: "streaming", streaming: false } },
      ]);
      const { handle } = yield* open();
      expect(yield* handle.snapshot()).toMatchObject({
        parts: [done],
        usage,
        extensionUi: state.extensionUi,
        streaming: false,
      });
    }).pipe(Effect.provide(metadata)),
);

it("deduplicates queued inputs by turn ID rather than native message ID", () => {
  const queueTurn = crypto.randomUUID();
  const snapshot: IntegrationSnapshot = {
    streaming: false,
    messages: [
      {
        role: "user",
        id: "native-q",
        turnId: queueTurn,
        text: "once",
      },
    ],
  };
  const out = projectSnapshot(binding, snapshot, { queue: true }, "/repo", [
    { turnId: queueTurn, text: "once", delivery: "follow-up" },
  ]);
  expect(out.parts).toHaveLength(1);
});

it("shows who sent a message from another session, only from Cake's own envelope", () => {
  const metadata = {
    version: 1,
    messageId: crypto.randomUUID(),
    threadId: crypto.randomUUID(),
    sequence: 1,
    expectsResponse: true,
    resultDelivery: "reply",
    sender: { sessionId: "sender", title: "Project Chat", kind: "cake-chat" },
  } as const;
  const part = (id: string, text: string) =>
    ({ kind: "text", id, role: "user", status: "complete", text }) as const;
  const parts = [
    part("real", encodeCrossSessionMessage("Do this", metadata)),
    // An integration cannot name a sender by itself.
    { ...part("claimed", "Do that"), crossSession: metadata },
  ];
  const out = projectSnapshot(binding, { streaming: false, messages: [], parts });
  expect(out.parts).toEqual([
    expect.objectContaining({ id: "real", text: "Do this", crossSession: metadata }),
    part("claimed", "Do that"),
  ]);
  expect(
    projectActivity(binding.sessionId, { type: "part-updated", part: parts[0]! }, false),
  ).toMatchObject({ part: { text: "Do this", crossSession: metadata } });
});

it("keeps the turn ID of a user message, from parts and from plain messages", () => {
  const turnId = crypto.randomUUID();
  const part = {
    kind: "text",
    id: "native-1",
    role: "user",
    status: "complete",
    text: "",
    turnId,
  } as const;
  expect(projectSnapshot(binding, { streaming: false, messages: [], parts: [part] }).parts).toEqual(
    [part],
  );
  expect(projectActivity(binding.sessionId, { type: "part-updated", part }, false)).toMatchObject({
    part: { turnId },
  });
  const messages = [{ id: "native-1", role: "user", text: "yes", turnId }] as const;
  expect(projectSnapshot(binding, { streaming: false, messages }).parts).toMatchObject([
    { role: "user", text: "yes", turnId },
  ]);
});

it("names what Cake queued by itself instead of showing its instructions", () => {
  const waiting = (internal?: Schema.JsonObject) => ({
    turnId: crypto.randomUUID(),
    text: "Instructions for the agent",
    delivery: "follow-up" as const,
    ...(internal ? { metadata: { internal } } : null),
  });
  const out = projectSnapshot(
    binding,
    { streaming: true, messages: [], parts: [] },
    { queue: true },
    "/repo",
    [waiting({ _tag: "RecommendedTodo", todoId: "todo", title: "Verify the build" }), waiting()],
  );
  expect(out.parts).toMatchObject([
    {
      text: "Suggested: Verify the build",
      queuedInput: { text: "Suggested: Verify the build", internal: "RecommendedTodo" },
    },
    { text: "Instructions for the agent" },
  ]);
  expect(out.parts[1]).not.toHaveProperty("queuedInput.internal");
});

it("the queue retains an unrelated tool sharing its turn ID", () => {
  const queueTurn = crypto.randomUUID();
  const snapshot: IntegrationSnapshot = {
    streaming: false,
    messages: [],
    parts: [
      {
        kind: "tool",
        id: queueTurn,
        name: "read",
        state: "success",
        input: "{}",
      },
    ],
  };
  const out = projectSnapshot(binding, snapshot, { queue: true }, "/repo", [
    { turnId: queueTurn, text: "once", delivery: "follow-up" },
  ]);
  expect(out.parts.map((p) => p.kind)).toEqual(["tool", "text"]);
  expect(out.parts.map((p) => p.id)).toEqual([queueTurn, `queue:${queueTurn}`]);
});

for (const status of ["error", "streaming", "complete"] as const) {
  const turnId = crypto.randomUUID();
  const canceled = crypto.randomUUID();
  it.effect(`recovers a consumed turn as successful only with a complete reply: ${status}`, () =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      const settlements: string[] = [];
      const integration: CakeIntegration = {
        id: binding.integrationId,
        name: "Alt",
        async open() {
          return {
            async snapshot() {
              return {
                streaming: false,
                messages: [],
                parts: [
                  {
                    kind: "text",
                    role: "assistant",
                    entryId: "entry",
                    id: "a",
                    text: "partial",
                    status,
                    responseToTurnIds: [turnId],
                  },
                ],
              };
            },
            async receipt(id) {
              return id === turnId ? "consumed" : "canceled";
            },
            async close() {},
            async submit() {},
            async stop() {},
          };
        },
      };
      yield* openIntegrationSession({
        binding,
        integration,
        storage: yield* SessionBindingStorage,
        cleanupScope: yield* Scope.Scope,
        host,
        retain: () => Effect.void,
        options: {
          ...options({ sessionId: binding.sessionId }),
          onTurnSettled: (e) =>
            Effect.gen(function* () {
              settlements.push(e.turnId + ":" + e.outcome);
              if (e.turnId === canceled) yield* Deferred.succeed(done, undefined);
            }),
        },
      });
      yield* Deferred.await(done);
      expect(settlements.includes(turnId + ":complete")).toBe(status === "complete");
    }).pipe(
      Effect.provide(
        Layer.mock(SessionBindingStorage, {
          get: () =>
            Effect.succeed({
              ...binding,
              integration: binding.integrationId,
              sessionDirectory: "/sessions",
              workingDirectory: "/tmp",
              createdAt: 1,
              pendingTurns: [{ turnId }, { turnId: canceled }],
            }),
          updateMetadata: () => Effect.void,
        }),
      ),
    ),
  );
}

it.effect.each(["snapshot", "settled", "streaming", "resolve", "resolve a command"] as const)(
  "holds the session for work outside a turn, and lets go once a report ends it (%s)",
  (ending) =>
    Effect.gen(function* () {
      const idle: IntegrationSnapshot = { messages: [], streaming: false };
      const busy: IntegrationSnapshot =
        ending === "snapshot" || ending === "resolve"
          ? { ...idle, backgroundWork: true }
          : ending === "resolve a command"
            ? { ...idle, backgroundCommand: true }
            : { ...idle, streaming: true };
      let holds = 0;
      let state = busy;
      let emit = (_event: IntegrationEvent) => {};
      const held = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const open = yield* openIntegrationSession({
        integration: {
          id: "independent",
          name: "Example",
          async open(request) {
            emit = request.emit;
            return {
              snapshot: async () => state,
              submit: async () => {},
              stop: async () => {},
              close: async () => {},
            };
          },
        },
        binding,
        storage: yield* SessionBindingStorage,
        cleanupScope: yield* Scope.Scope,
        host,
        retain: () => {
          holds += 1;
          return Deferred.succeed(held, undefined).pipe(
            Effect.andThen(Effect.addFinalizer(() => Deferred.succeed(released, undefined))),
          );
        },
        options: options(),
      });
      emit({ type: "snapshot", snapshot: busy });
      yield* Deferred.await(held);
      expect(open.active()).toEqual([]);
      expect(open.work().working).toBe(ending !== "resolve a command");
      state = idle;
      if (ending === "resolve" || ending === "resolve a command") {
        yield* open.withdrawForResolution();
        // What still runs is about to end with the session, so it must not hold it again.
        emit({ type: "snapshot", snapshot: busy });
        yield* TestClock.adjust("5 seconds");
        expect(holds).toBe(1);
      } else {
        emit(
          ending === "snapshot"
            ? { type: "snapshot", snapshot: idle }
            : ending === "streaming"
              ? { type: "streaming", streaming: false }
              : { type: "settled", turnId: "outside-cake", outcome: "complete" },
        );
        // A turn that reads the agent's report may follow.
        yield* TestClock.adjust("1 second");
        expect(yield* Deferred.isDone(released)).toBe(false);
        expect(open.work().working).toBe(true);
        while (!(yield* Deferred.isDone(released))) yield* TestClock.adjust("1 second");
      }
      yield* Deferred.await(released);
      if (!ending.startsWith("resolve")) expect(open.work().working).toBe(false);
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

const queuedTurnIds = (update: CakeSessionUpdate) =>
  update._tag === "Event" && update.event.type === "snapshot-updated"
    ? update.event.snapshot.parts.flatMap((part) =>
        part.kind === "text" && part.queuedInput ? [part.queuedInput.turnId] : [],
      )
    : undefined;
const input = (turnId: string, delivery: IntegrationInput["delivery"], text: string) => ({
  turnId,
  delivery,
  text,
  attachments: [],
  markdown: false,
});

it.effect(
  "a busy queue owner projects a queued prompt, and a prompt sent past a paused queue goes ahead of held input",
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
      const held = crypto.randomUUID();
      const direct = crypto.randomUUID();
      const subscribed = yield* Deferred.make<void>();
      const projected = yield* handle.updates.pipe(
        Stream.tap((update) =>
          update._tag === "Snapshot" ? Deferred.succeed(subscribed, undefined) : Effect.void,
        ),
        Stream.filter((update) => queuedTurnIds(update)?.join() === held),
        Stream.runHead,
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      // A programmatic prompt sent while busy is queued by the owner, so Cake refreshes the queue.
      yield* handle.submit(input(held, "prompt", "held"));
      expect((yield* Fiber.join(projected))._tag).toBe("Some");
      yield* handle.setQueuePaused(true);
      yield* handle.submit({ ...input(direct, "prompt", "direct"), skipPausedQueue: true });
      expect(yield* handle.listQueuedMessages()).toEqual({
        followUp: ["direct", "held"],
        steering: [],
      });
      expect((yield* handle.snapshot()).queuePaused).toBe(true);
    }).pipe(Effect.provide(metadata)),
);

const reminders = (text: string) => ({
  _tag: "UserWithReminders" as const,
  notices: [],
  text,
  userText: text,
});

/** The queued fixture with everything a restart needs, over a journal that can fail. With
 * `sendsEdited`, a message starts to run in the same moment as it is edited. */
const openJournaled = Effect.fn("Test.openJournaled")(function* (sendsEdited = false) {
  const journal: { record?: RuntimeRecoveryRecord; broken?: boolean } = {};
  const integration: CakeIntegration = {
    ...queuedIntegration,
    capabilities: {
      ...queuedIntegration.capabilities,
      attachments: true,
      recover: true,
      receipts: true,
    },
    async open(request) {
      const session = await queuedIntegration.open(request);
      const removed = new Set<string>();
      const sent = new Set<string>();
      return {
        ...session,
        recover: async () => undefined,
        receipt: async (id) => (removed.has(id) ? "canceled" : undefined),
        queue: {
          ...session.queue!,
          list: async () => (await session.queue!.list()).filter((item) => !sent.has(item.turnId)),
          async edit(id, text) {
            await session.queue!.edit!(id, text);
            if (sendsEdited) sent.add(id);
          },
          async remove(id) {
            await session.queue!.remove(id);
            removed.add(id);
          },
        },
      };
    },
  };
  const { handle } = yield* openIntegrationSession({
    integration,
    binding: { ...binding, integrationId: integration.id },
    storage: yield* SessionBindingStorage,
    cleanupScope: yield* Scope.Scope,
    host,
    retain: () => Effect.void,
    options: options(),
    recovery: {
      list: () => Effect.succeed([]),
      get: () => Effect.succeed(journal.record),
      update: (record) =>
        journal.broken
          ? Effect.fail(
              new RuntimeRecoveryStorageError({ operation: "write", message: "Disk full" }),
            )
          : Effect.sync(() => {
              journal.record = record;
            }),
      remove: () => Effect.void,
    },
  });
  return { handle, journal };
});

it.effect("saves a queue edit for a restart before it reports the edit done", () =>
  Effect.gen(function* () {
    const { handle, journal } = yield* openJournaled();
    const [first, second, third] = [0, 1, 2].map(() => crypto.randomUUID());
    const file = { kind: "file" as const, name: "a.txt", path: "/tmp/a.txt" };
    for (const [id, text] of [
      [first!, "one"],
      [second!, "two"],
      [third!, "three"],
    ] as const)
      yield* handle.submit({
        ...input(id, "follow-up", text),
        attachments: [file],
        internal: reminders(text),
      });
    // This integration does not say which turns are running, so Cake counts the queued ones too.
    expect((yield* handle.snapshot()).streaming).toBe(true);
    const saved = () => journal.record?.inputs.map(({ turnId, text }) => [turnId, text]);

    yield* handle.updateQueuedMessage(first!, "changed");
    expect(saved()).toEqual([
      [first, "changed"],
      [second, "two"],
      [third, "three"],
    ]);
    // The reminders repeat the old words, so only the edited message loses them.
    expect(journal.record?.inputs.map(({ internal }) => internal?._tag)).toEqual([
      undefined,
      "UserWithReminders",
      "UserWithReminders",
    ]);
    expect(journal.record?.inputs[0]?.attachments).toEqual([file]);

    yield* handle.removeQueuedMessage(second!);
    expect(saved()).toEqual([
      [first, "changed"],
      [third, "three"],
    ]);
    expect(journal.record?.canceledInputIds).toEqual([second]);

    journal.broken = true;
    const failure = yield* Effect.flip(handle.updateQueuedMessage(third!, "unsaved"));
    expect(failure.message).toMatch(/could not save that for a restart.*Disk full/);
    expect(yield* handle.listQueuedMessages()).toEqual({
      followUp: ["changed", "unsaved"],
      steering: [],
    });
    expect(saved()?.at(-1)).toEqual([third, "three"]);

    // The queue has the text already, so saving it again changes only what a restart sends.
    journal.broken = false;
    yield* handle.updateQueuedMessage(third!, "unsaved");
    expect(saved()?.at(-1)).toEqual([third, "unsaved"]);
    expect(journal.record?.inputs.at(-1)?.internal).toBeUndefined();
  }).pipe(Effect.provide(metadata)),
);

it.effect("keeps a queue paused for a restart until the user resumes it", () =>
  Effect.gen(function* () {
    const { handle, journal } = yield* openJournaled();
    const add = (delivery: "follow-up" | "prompt") =>
      handle.submit(input(crypto.randomUUID(), delivery, "More"));
    yield* add("follow-up");
    expect(journal.record?.state).toBe("active");
    journal.broken = true;
    expect((yield* Effect.flip(handle.setQueuePaused(true))).message).toMatch(
      /is paused, but Cake could not save that for a restart.*Disk full/,
    );
    journal.broken = false;
    yield* handle.setQueuePaused(true);
    expect(journal.record?.state).toBe("stopped");
    yield* add("follow-up");
    expect(journal.record?.state).toBe("stopped");
    yield* handle.setQueuePaused(false);
    expect(journal.record?.state).toBe("active");
    yield* handle.abort();
    expect(journal.record?.state).toBe("stopped");
    yield* add("prompt");
    expect(journal.record?.state).toBe("active");
  }).pipe(Effect.provide(metadata)),
);

it.effect("saves an edit that could not be saved together with the next change", () =>
  Effect.gen(function* () {
    const { handle, journal } = yield* openJournaled();
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    yield* handle.submit(input(first, "follow-up", "one"));
    yield* handle.submit(input(second, "follow-up", "two"));
    journal.broken = true;
    yield* Effect.flip(handle.updateQueuedMessage(first, "changed"));
    journal.broken = false;
    yield* handle.removeQueuedMessage(second);
    expect(journal.record?.inputs.map(({ turnId, text }) => [turnId, text])).toEqual([
      [first, "changed"],
    ]);
  }).pipe(Effect.provide(metadata)),
);

it.effect("saves an edit of a message that is sent before Cake looks at the queue again", () =>
  Effect.gen(function* () {
    const { handle, journal } = yield* openJournaled(true);
    const id = crypto.randomUUID();
    yield* handle.submit({
      ...input(id, "follow-up", "Delete the old files"),
      internal: reminders("Delete the old files"),
    });
    yield* handle.updateQueuedMessage(id, "Keep the old files");
    expect(yield* handle.listQueuedMessages()).toEqual({ followUp: [], steering: [] });
    expect(journal.record?.inputs).toMatchObject([{ turnId: id, text: "Keep the old files" }]);
    expect(JSON.stringify(journal.record)).not.toContain("Delete the old files");
  }).pipe(Effect.provide(metadata)),
);

const externalOwner = (
  initial: IntegrationSnapshot,
): {
  integration: CakeIntegration;
  state: { current: IntegrationSnapshot };
  emit: (event: IntegrationEvent) => void;
} => {
  const state = { current: initial };
  let send: (event: IntegrationEvent) => void = () => {};
  return {
    state,
    emit: (event) => send(event),
    integration: {
      id: binding.integrationId,
      name: "External",
      async open(request) {
        send = request.emit;
        return {
          async snapshot() {
            return state.current;
          },
          async submit() {},
          async stop() {},
          async close() {},
        };
      },
    },
  };
};
const message = (id: string, timestamp?: number) => ({
  id,
  role: "assistant" as const,
  text: id,
  ...(timestamp === undefined ? null : { timestamp }),
});
const metadataSink = (stored: { messageCount?: number; modifiedAt?: number }) => {
  const patches: { messageCount?: number; modifiedAt?: number }[] = [];
  return {
    patches,
    layer: Layer.mock(SessionBindingStorage, {
      get: () =>
        Effect.succeed({
          ...binding,
          integration: binding.integrationId,
          sessionDirectory: "/sessions",
          workingDirectory: "/project",
          createdAt: 1,
          ...stored,
        }),
      updateMetadata: (_id, { messageCount, modifiedAt }) =>
        Effect.sync(() => {
          if (messageCount !== undefined || modifiedAt !== undefined)
            patches.push({
              ...(messageCount === undefined ? null : { messageCount }),
              ...(modifiedAt === undefined ? null : { modifiedAt }),
            });
        }),
    }),
  };
};
const openExternal = (integration: CakeIntegration, changes: Queue.Queue<void>) =>
  Effect.gen(function* () {
    return yield* openIntegrationSession({
      integration,
      binding,
      storage: yield* SessionBindingStorage,
      cleanupScope: yield* Scope.Scope,
      host,
      retain: () => Effect.void,
      options: {
        ...options({ sessionId: binding.sessionId }),
        onSessionChanged: Queue.offer(changes, undefined).pipe(Effect.asVoid),
        onTurnSettled: () => Effect.die("An external turn owes Cake no settlement callback"),
      },
    });
  });

it.effect(
  "an unsolicited external settlement updates sidebar metadata from native timestamps only",
  () => {
    const sink = metadataSink({ messageCount: 1, modifiedAt: 100 });
    return Effect.gen(function* () {
      const owner = externalOwner({ messages: [message("first", 100)], streaming: false });
      const changes = yield* Queue.unbounded<void>();
      yield* openExternal(owner.integration, changes);
      owner.state.current = {
        streaming: false,
        messages: [message("first", 100), message("question", 200), message("answer", 300)],
      };
      owner.emit({ type: "settled", turnId: "external", outcome: "complete", result: "answer" });
      yield* Queue.take(changes);
      expect(sink.patches).toEqual([{ messageCount: 3, modifiedAt: 300 }]);
    }).pipe(Effect.provide(sink.layer));
  },
);

it.effect(
  "external snapshots sync metadata only when settled, using the current time for live growth",
  () => {
    const sink = metadataSink({ messageCount: 1, modifiedAt: 100 });
    return Effect.gen(function* () {
      yield* TestClock.setTime(5_000);
      const owner = externalOwner({ messages: [message("first")], streaming: false });
      const changes = yield* Queue.unbounded<void>();
      yield* openExternal(owner.integration, changes);
      const grown = [message("first"), message("second")];
      owner.emit({ type: "snapshot", snapshot: { messages: grown, streaming: true } });
      owner.emit({ type: "snapshot", snapshot: { messages: grown, streaming: false } });
      yield* Queue.take(changes);
      expect(sink.patches).toEqual([{ messageCount: 2, modifiedAt: 5_000 }]);
    }).pipe(Effect.provide(sink.layer));
  },
);

it.effect(
  "cold-reopening an idle session corrects its count without dating it, and skips unchanged snapshots",
  () => {
    const sink = metadataSink({ messageCount: 1, modifiedAt: 100 });
    return Effect.gen(function* () {
      yield* TestClock.setTime(5_000);
      const old = { messages: [message("a"), message("b"), message("c")], streaming: false };
      const owner = externalOwner(old);
      const changes = yield* Queue.unbounded<void>();
      yield* openExternal(owner.integration, changes);
      owner.emit({ type: "snapshot", snapshot: old });
      owner.emit({ type: "snapshot", snapshot: old });
      owner.emit({
        type: "snapshot",
        snapshot: { ...old, messages: [...old.messages, message("d", 900)] },
      });
      yield* Queue.take(changes);
      yield* Queue.take(changes);
      expect(sink.patches).toEqual([{ messageCount: 3 }, { messageCount: 4, modifiedAt: 900 }]);
    }).pipe(Effect.provide(sink.layer));
  },
);
