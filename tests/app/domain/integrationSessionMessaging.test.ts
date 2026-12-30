import assert from "node:assert/strict";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, FileSystem, Layer, Stream } from "effect";
import { milestones } from "../../helpers/milestones";
import { processState } from "../helpers/process-state";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { parseCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import {
  getState,
  setProjectSessionLabels,
  setUtilityModel,
} from "../../../src/domain/application/application";
import * as agentControl from "../../../src/domain/application/agentControl";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import * as projectSessionOperations from "../../../src/domain/project-sessions/projectSessionOperations";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import * as runtimeRecovery from "../../../src/domain/project-sessions/runtimeRecovery";
import * as scheduledMessages from "../../../src/domain/scheduled-messages/scheduledMessages";
import * as updateBatches from "../../../src/domain/session-families/updateBatches";
import type {
  CakeIntegration,
  InputReceipt,
  IntegrationInput,
  IntegrationMessage,
} from "../../../src/integration-sdk";
import { IntegrationSessionsLive } from "../../../src/layers/IntegrationSessions";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { PiModels } from "../../../src/services/pi/PiModels";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import {
  makeRuntimeRecoveryStorageLive,
  RuntimeRecoveryStorage,
} from "../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { makeScheduledMessageStorageLive } from "../../../src/services/storage/ScheduledMessageStorage";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { makeIntegrationStorageLive } from "../helpers/integrationStorage";
import { fakeRuntime } from "../helpers/piRuntimeFixture";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";

const runUpdatePass = Effect.flatMap(updateBatches.makePass(), (pass) => pass());

const sessionId = "00000000-0000-4000-8000-0000000000a1";
const location = {
  projectPath: "/project",
  projectName: "Project",
  workingDirectory: "/project",
  sessionDirectory: "/cake/sessions",
  resolvedSessionDirectory: "/cake/resolved",
};
const cakeChat = {
  kind: "cake-chat" as const,
  sessionId: CAKE_CHAT_SESSION_ID,
  title: "Cake Chat",
};
const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

interface SavedConversation {
  messages: IntegrationMessage[];
  receipts: Record<string, InputReceipt>;
  queue: IntegrationInput[];
}

/**
 * An agent that keeps its conversation in its own storage. Like the real ones, it reads that
 * storage when a session opens, works on a copy, and finishes saving before `close` resolves.
 * "Hold" keeps a turn running until it is stopped; any other message is answered at once. "Leave"
 * leaves a command running after the answer, which ends when the agent's program does. Messages
 * that arrive meanwhile wait in its queue, and Stop leaves them there.
 */
const scriptedAgent = ({ closes = Promise.resolve(), keepMessages = true } = {}) => {
  const saved: SavedConversation = { messages: [], receipts: {}, queue: [] };
  const calls = { opens: 0, nativeRefs: new Set<string>(), submits: [] as IntegrationInput[] };
  const activity = milestones();
  const completed = new Set<string>();
  let open = 0;
  let mostOpen = 0;
  const settled = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const integration: CakeIntegration = {
    id: "scripted",
    name: "Scripted",
    capabilities: { receipts: true, queue: true, steer: true, recover: true },
    async create({ sessionId }) {
      return `scripted://${sessionId}`;
    },
    history: {
      async inspect() {
        return { messages: [...saved.messages], streaming: false };
      },
    },
    async open({ nativeRef, emit }) {
      calls.opens++;
      calls.nativeRefs.add(nativeRef);
      mostOpen = Math.max(mostOpen, ++open);
      const state = structuredClone(saved);
      let running: string | undefined;
      let backgroundCommand = false;
      const snapshot = () => ({
        messages: [...state.messages],
        streaming: running !== undefined,
        activeTurnIds: running ? [running] : [],
        backgroundCommand,
      });
      const settle = (turnId: string, outcome: "complete" | "aborted", result?: string) => {
        running = undefined;
        state.receipts[turnId] = outcome === "aborted" ? "canceled" : "consumed";
        if (keepMessages && result)
          state.messages.push({ id: `${turnId}:a`, role: "assistant", turnId, text: result });
        emit({ type: "snapshot", snapshot: snapshot() });
        emit({ type: "settled", turnId, outcome, ...(result ? { result } : null) });
        completed.add(turnId);
        activity.changed();
        settled.resolve();
      };
      return {
        async snapshot() {
          return snapshot();
        },
        async submit(input) {
          calls.submits.push(input);
          activity.changed();
          const { turnId } = input;
          if (running) {
            state.queue.push({ ...input, delivery: "follow-up" });
            state.receipts[turnId] = "pending";
            return;
          }
          const text = parseCrossSessionMessage(input.text)?.text ?? input.text;
          state.receipts[turnId] = "consumed";
          if (keepMessages) state.messages.push({ id: `${turnId}:u`, role: "user", turnId, text });
          running = turnId;
          backgroundCommand = text.startsWith("Leave");
          emit({ type: "snapshot", snapshot: snapshot() });
          if (!text.startsWith("Hold"))
            setImmediate(() => settle(turnId, "complete", `Answer to: ${text}`));
        },
        async stop() {
          if (running) settle(running, "aborted");
        },
        async receipt(turnId) {
          return state.receipts[turnId];
        },
        async recover() {},
        queue: {
          async list() {
            return [...state.queue];
          },
          async remove(turnId) {
            state.queue = state.queue.filter((item) => item.turnId !== turnId);
          },
          async move(turnId, beforeTurnId) {
            const moved = state.queue.filter((item) => item.turnId === turnId);
            state.queue = state.queue.filter((item) => item.turnId !== turnId);
            const before = state.queue.findIndex((item) => item.turnId === beforeTurnId);
            state.queue.splice(before < 0 ? state.queue.length : before, 0, ...moved);
          },
        },
        async close() {
          closing.resolve();
          await closes;
          Object.assign(saved, structuredClone(state));
          open--;
          activity.changed();
          closed.resolve();
        },
      };
    },
  };
  return {
    integration,
    saved,
    calls,
    completed,
    eventually: (done: () => boolean, what: string) =>
      activity.until(Effect.sync(done), Boolean).pipe(Effect.withSpan(what)),
    open: () => open,
    mostOpen: () => mostOpen,
    settled: Effect.promise(() => settled.promise),
    closing: Effect.promise(() => closing.promise),
    closed: Effect.promise(() => closed.promise),
  };
};

/** One backend lifetime. A second one over the same root and agent is a restarted Cake. */
const fixture = Effect.fn("IntegrationMessagingTest.fixture")(function* (
  root: string,
  agent: ReturnType<typeof scriptedAgent> = scriptedAgent(),
) {
  const piCreates: string[] = [];
  const registry = makeIntegrationRegistry({
    id: "pi",
    name: "Pi",
    async open() {
      throw new Error("Do not open Pi");
    },
  });
  yield* registry.register(agent.integration);
  const project = {
    path: "/project",
    name: "Project",
    addedAt: "2026-01-01T00:00:00.000Z",
    lastOpenedAt: "2026-01-01T00:00:00.000Z",
  };
  const base = Layer.mergeAll(
    AgentControlTestLive,
    makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
    familyStorageHarness().layer,
    SessionCatalogChanges.layer,
    fakeApplicationState({}, { ...defaultApplicationState(), projects: [project] }),
    fakeManagedWorktrees(),
    fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
    makeIntegrationStorageLive(join(root, "state")).pipe(Layer.provide(platform)),
    Layer.succeed(IntegrationRegistry, registry),
    platform,
    ScheduledMessages.layer.pipe(
      Layer.provide(
        makeScheduledMessageStorageLive(join(root, "state")).pipe(Layer.provide(platform)),
      ),
    ),
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.sync(() => {
          piCreates.push(options.sessionId ?? "new");
          return fakeRuntime(options, () => undefined);
        }),
    }).pipe(
      Layer.provideMerge(
        makeRuntimeRecoveryStorageLive(join(root, "state")).pipe(Layer.provide(platform)),
      ),
    ),
  );
  const context = yield* Layer.build(IntegrationSessionsLive.pipe(Layer.provideMerge(base)));
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.scoped, Effect.provide(context));
  return {
    agent,
    piCreates,
    run,
    /** What a launch without a pane does: nothing holds the session once its turn ends. */
    launch: (text: string) =>
      run(
        Effect.gen(function* () {
          const handle = yield* projectSessionOperations.acquireTarget(location, sessionId, true, {
            integration: "scripted",
            provider: "",
            modelId: "",
            thinkingLevel: "off",
            fastMode: false,
          });
          yield* handle.prompt(text);
        }),
      ),
    fromCakeChat: (command: string, input: JsonObject) =>
      run(agentControl.invoke(command, { sessionId, ...input }, cakeChat)),
    live: () =>
      run(
        Effect.gen(function* () {
          return yield* (yield* CakeSessionRuntimes).hasCurrent({ ...location, sessionId });
        }),
      ),
    journal: () => Context.get(context, RuntimeRecoveryStorage).get(sessionId),
  };
});

const temporaryRoot = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
});

describe("initial labels for a non-Pi Project Session", () => {
  for (const choice of [
    "automatic",
    "manual before",
    "manual during",
    "no match",
    "empty transcript",
  ] as const)
    it.effect(`selects only once and respects the user's labels: ${choice}`, () =>
      Effect.gen(function* () {
        const f = yield* fixture(
          yield* temporaryRoot,
          scriptedAgent({ keepMessages: choice !== "empty transcript" }),
        );
        const [feature, bug] = defaultApplicationState().globalSessionLabels;
        assert.ok(feature && bug);
        const manual = setProjectSessionLabels(location.projectPath, sessionId, [feature.id]);
        const requests: string[] = [];
        const selecting = yield* Deferred.make<void>();
        const result = yield* Deferred.make<string>();
        const finished = Promise.withResolvers<void>();
        const open = Effect.gen(function* () {
          const options = yield* acquireOptions({
            location,
            sessionId,
            newSession: true,
            initialConfiguration: {
              integration: "scripted",
              provider: "",
              modelId: "",
              thinkingLevel: "off",
              fastMode: false,
            },
          });
          const label = options.runtime.autoLabelSession;
          assert.ok(label);
          options.runtime.autoLabelSession = (input) => label(input).finally(finished.resolve);
          return yield* (yield* CakeSessionRuntimes).acquire(options);
        }).pipe(
          Effect.updateService(PiModels, (models) => ({
            ...models,
            complete: ({ context }) =>
              Effect.gen(function* () {
                requests.push(context);
                yield* Deferred.succeed(selecting, undefined);
                return yield* Deferred.await(result);
              }),
          })),
        );
        yield* f.run(
          Effect.gen(function* () {
            yield* setUtilityModel({
              provider: "fixture",
              modelId: "labels",
              thinkingLevel: "off",
            });
            const handle = yield* open;
            if (choice === "manual before") yield* manual;
            yield* handle.prompt("Fix the crash", [], false, undefined, false);
            if (choice !== "manual before") yield* Deferred.await(selecting);
            yield* f.agent.settled;
            if (choice === "manual during") {
              yield* handle.prompt("Another question while selecting");
              yield* manual;
            }
            yield* Deferred.succeed(result, JSON.stringify(choice === "no match" ? [] : [bug.id]));
            yield* Effect.promise(() => finished.promise);
            const assignments = (yield* getState()).projects[0]?.workflow?.assignments ?? [];
            expect(assignments).toEqual(
              choice === "no match"
                ? []
                : [{ sessionId, labelIds: [choice.startsWith("manual") ? feature.id : bug.id] }],
            );
            yield* setProjectSessionLabels(location.projectPath, sessionId, []);
            if (choice !== "manual during") yield* handle.prompt("After clearing labels");
          }),
        );
        yield* f.agent.closed;
        // A window can still submit through start after the session has already been saved.
        yield* f.run(Effect.flatMap(open, (handle) => handle.prompt("Reopened")));
        expect(requests).toHaveLength(choice === "manual before" ? 0 : 1);
        if (choice !== "manual before")
          expect(requests[0]).toContain('"userRequest":"Fix the crash"');
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );
});

describe("messaging a custom-integration session after its turn ended, with no pane open", () => {
  for (const outcome of ["completed", "stopped"] as const)
    for (const moment of ["settled", "closing", "closed"] as const)
      it.live(`delivers once to a ${outcome} session, sent as soon as it is ${moment}`, () =>
        Effect.gen(function* () {
          const f = yield* fixture(yield* temporaryRoot);
          const first = outcome === "stopped" ? "Hold this" : "First question";
          yield* f.launch(first);
          // The message does not wait for Stop to return, only for the turn it ended.
          const stop =
            outcome === "stopped"
              ? yield* f.fromCakeChat("sessions.abort", {}).pipe(Effect.forkScoped)
              : undefined;
          yield* f.agent[moment];
          const sent = yield* f.fromCakeChat("sessions.send", {
            text: "Second question",
            delivery: "prompt",
          });
          expect(sent).toMatchObject({ ok: true, delivery: "prompt" });
          if (stop) expect(yield* Fiber.join(stop)).toMatchObject({ ok: true });
          yield* f.agent.eventually(
            () => f.agent.saved.messages.at(-1)?.text === "Answer to: Second question",
            "the answer",
          );
          expect(f.agent.saved.messages.map((message) => message.text)).toEqual([
            first,
            ...(outcome === "stopped" ? [] : ["Answer to: First question"]),
            "Second question",
            "Answer to: Second question",
          ]);
          expect(f.agent.calls.submits).toHaveLength(2);
          expect([...f.agent.calls.nativeRefs]).toEqual([`scripted://${sessionId}`]);
          expect(f.agent.mostOpen()).toBe(1);
          // Nothing needs the session any more, and the sender was never opened.
          yield* f.agent.eventually(() => f.agent.open() === 0, "the runtime to close");
          expect(yield* f.live()).toBe(false);
          expect(f.piCreates).toEqual([]);
          expect(yield* f.journal()).toMatchObject({ state: "complete", inputs: [] });
        }).pipe(Effect.scoped, Effect.provide(platform)),
      );
});

it.effect("reopens a session whose integration never finishes closing, after 10 seconds", () =>
  Effect.gen(function* () {
    const stuck = Promise.withResolvers<void>();
    const agent = scriptedAgent({ closes: stuck.promise });
    const f = yield* fixture(yield* temporaryRoot, agent);
    // Only so that the test itself can end.
    yield* Effect.addFinalizer(() => Effect.sync(() => stuck.resolve()));
    yield* f.launch("First question");
    yield* f.agent.closing;
    const sent = yield* f
      .fromCakeChat("sessions.send", { text: "Second question", delivery: "prompt" })
      .pipe(Effect.forkScoped);
    yield* TestClock.adjust(0);
    yield* TestClock.adjust("9 seconds");
    expect(f.agent.calls.opens).toBe(1);
    yield* TestClock.adjust("1 second");
    expect(yield* Fiber.join(sent)).toMatchObject({ ok: true });
    expect(f.agent.calls.submits).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

const other = "00000000-0000-4000-8000-0000000000b2";
/** `sessions.pending` and `sessions.reorder`, as each kind of caller reaches them. */
const queueFrom = (
  f: Effect.Success<ReturnType<typeof fixture>>,
  target = sessionId,
): Record<
  "Cake Chat" | "a Project Session",
  {
    readonly pending: Effect.Effect<unknown, { readonly _tag: string }>;
    readonly moveFirst: (itemId: string) => Effect.Effect<unknown, { readonly _tag: string }>;
  }
> => {
  const { signal } = new AbortController();
  const control = Effect.gen(function* () {
    const { runtime } = yield* acquireOptions({ location, sessionId: other, newSession: false });
    assert.ok(runtime.currentSessionControl);
    return runtime.currentSessionControl;
  });
  return {
    "Cake Chat": {
      pending: f.run(sessionChats.inspect({ sessionId: target, kind: "pending" })),
      moveFirst: (itemId: string) =>
        f.run(sessionChats.reorderQueuedMessage({ sessionId: target, itemId, position: 1 })),
    },
    "a Project Session": {
      pending: f.run(
        Effect.gen(function* () {
          const { pendingMessages } = yield* control;
          assert.ok(pendingMessages);
          return yield* Effect.promise(() => pendingMessages(target, signal));
        }),
      ),
      moveFirst: (itemId: string) =>
        f.run(
          Effect.gen(function* () {
            const { reorderPendingMessage } = yield* control;
            assert.ok(reorderPendingMessage);
            return yield* Effect.promise(() =>
              reorderPendingMessage(target, { itemId, position: 1 }, signal),
            );
          }),
        ),
    },
  };
};

describe("reading the queue of a custom-integration session with no pane open", () => {
  for (const caller of ["Cake Chat", "a Project Session"] as const) {
    it.live(`answers ${caller} after a completed turn, and leaves the session closed`, () =>
      Effect.gen(function* () {
        const f = yield* fixture(yield* temporaryRoot);
        yield* f.launch("First question");
        yield* f.agent.closed;
        expect(yield* queueFrom(f)[caller].pending).toEqual({ items: [] });
        yield* f.agent.eventually(() => f.agent.open() === 0, "the runtime to close");
        expect(f.agent.calls.submits).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );

    it.live(`shows ${caller} the message that a stop left waiting, which keeps it open`, () =>
      Effect.gen(function* () {
        const f = yield* fixture(yield* temporaryRoot);
        yield* f.launch("Hold this");
        yield* f.fromCakeChat("sessions.send", { text: "Afterwards", delivery: "queue" });
        yield* f.fromCakeChat("sessions.abort", {});
        expect(yield* queueFrom(f)[caller].pending).toMatchObject({
          items: [{ itemId: f.agent.calls.submits.at(-1)?.turnId, lane: "follow-up" }],
        });
        expect(f.agent.calls.opens).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );

    it.live(`shows and reorders a closed session's own queue for ${caller}`, () =>
      Effect.gen(function* () {
        const f = yield* fixture(yield* temporaryRoot);
        yield* f.launch("First question");
        yield* f.agent.closed;
        const [second, third] = [crypto.randomUUID(), crypto.randomUUID()];
        f.agent.saved.queue = [second, third].map((turnId) => ({
          turnId,
          text: "Written in the agent's own app",
          delivery: "follow-up",
        }));
        const queue = queueFrom(f)[caller];
        const items = (...ids: string[]) => ({ items: ids.map((itemId) => ({ itemId })) });
        expect(yield* queue.pending).toMatchObject(items(second, third));
        yield* queue.moveFirst(third);
        expect(yield* queue.pending).toMatchObject(items(third, second));
        yield* f.agent.eventually(() => f.agent.open() === 0, "the runtime to close");
        expect(f.agent.mostOpen()).toBe(1);
        expect(f.agent.calls.submits).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );

    it.live(`still tells ${caller} that a Pi session is not open, without opening it`, () =>
      Effect.gen(function* () {
        const f = yield* fixture(yield* temporaryRoot);
        expect(String(yield* Effect.exit(queueFrom(f, other)[caller].pending))).toContain(
          `Pi Session ${other} has not been assembled`,
        );
        expect(f.piCreates).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );
  }
});

describe("the other ways to reach a custom-integration session that has closed", () => {
  for (const delivery of ["queue", "steer"] as const)
    it.live(`runs a message sent with ${delivery} delivery`, () =>
      Effect.gen(function* () {
        const f = yield* fixture(yield* temporaryRoot);
        yield* f.launch("First question");
        yield* f.agent.closed;
        yield* f.fromCakeChat("sessions.send", { text: "Second question", delivery });
        yield* f.agent.eventually(
          () => f.agent.saved.messages.at(-1)?.text === "Answer to: Second question",
          "the answer",
        );
        expect(f.agent.saved.messages).toHaveLength(4);
        expect(f.agent.calls.submits).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );

  const scheduled = (id: string, sendAt: string) => ({
    id: `00000000-0000-4000-8000-0000000000${id}`,
    targetSessionId: sessionId,
    text: "Scheduled question",
    sendAt,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  /** Starts Cake's scheduled-message worker, and returns what is still scheduled afterwards. */
  const runScheduled = (
    f: Effect.Success<ReturnType<typeof fixture>>,
    message: ReturnType<typeof scheduled>,
    until: () => boolean,
  ) =>
    f.run(
      Effect.gen(function* () {
        const store = yield* ScheduledMessages;
        yield* scheduledMessages.initialize();
        yield* store.transact(() => Effect.succeed([message]));
        yield* scheduledMessages.runWorker.pipe(Effect.forkScoped);
        yield* f.agent.eventually(until, "the scheduled message");
        if (message.id === "c1")
          yield* store.changes().pipe(
            Stream.filter((state) => !state.messages.length),
            Stream.runHead,
          );
        return store.snapshot().messages;
      }),
    );

  it.live("delivers a scheduled message that is due", () =>
    Effect.gen(function* () {
      const f = yield* fixture(yield* temporaryRoot);
      yield* f.launch("First question");
      yield* f.agent.closed;
      const left = yield* runScheduled(
        f,
        scheduled("c1", "2026-01-01T00:00:00.000Z"),
        () => f.agent.saved.messages.length === 4,
      );
      expect(left).toEqual([]);
      expect(f.agent.calls.submits).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.live(
    "keeps a future scheduled message without an error, and without opening the session",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture(yield* temporaryRoot);
        yield* f.launch("First question");
        yield* f.agent.closed;
        const future = scheduled("c2", "2999-01-01T00:00:00.000Z");
        expect(yield* runScheduled(f, future, () => true)).toEqual([future]);
        expect(f.agent.calls.opens).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.live("answers the composer of an open pane, and closes with the pane", () =>
    Effect.gen(function* () {
      const f = yield* fixture(yield* temporaryRoot);
      yield* f.launch("First question");
      yield* f.agent.closed;
      yield* f.run(
        Effect.gen(function* () {
          const pane = yield* projectSessionOperations.observeConversation({ sessionId });
          const shown = yield* Deferred.make<void>();
          yield* pane.pipe(
            Stream.runForEach(() => Deferred.succeed(shown, undefined)),
            Effect.forkScoped,
          );
          yield* Deferred.await(shown);
          for (const [index, text] of ["Second question", "Third question"].entries()) {
            yield* sessionChats.deliver(
              { sessionId, text, attachments: [], renderUserMessageAsMarkdown: false },
              "prompt",
              "human",
            );
            yield* f.agent.eventually(() => f.agent.completed.size === index + 2, text);
            expect(f.agent.open()).toBe(1);
          }
        }),
      );
      yield* f.agent.eventually(() => f.agent.open() === 0, "the runtime to close with its pane");
      expect(f.agent.saved.messages).toHaveLength(6);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  for (const outcome of ["completed", "stopped"] as const)
    it.live(`replays nothing after Cake restarts, then answers a ${outcome} session`, () =>
      Effect.gen(function* () {
        const root = yield* temporaryRoot;
        const agent = scriptedAgent();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const f = yield* fixture(root, agent);
            yield* f.launch(outcome === "stopped" ? "Hold this" : "First question");
            if (outcome === "stopped") yield* f.fromCakeChat("sessions.abort", {});
            yield* agent.closed;
          }),
        );
        const f = yield* fixture(root, agent);
        yield* f.run(runtimeRecovery.initialize());
        expect(agent.calls.opens).toBe(1);
        yield* f.fromCakeChat("sessions.send", { text: "Second question", delivery: "prompt" });
        yield* agent.eventually(
          () => agent.saved.messages.at(-1)?.text === "Answer to: Second question",
          "the answer",
        );
        expect(agent.calls.submits).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );

  it.live("tells the chat that started it when a restart ended its background command", () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const agent = scriptedAgent();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture(root, agent);
          yield* f.launch("Leave the tests running");
          yield* agent.settled;
          yield* processState(
            f.journal(),
            (record) => record?.state === "complete" && record.background === "running",
          );
          // No window shows it, and its turn is over.
          expect(agent.open()).toBe(1);
          expect(yield* f.journal()).toMatchObject({ state: "complete", background: "running" });
        }),
      );
      const f = yield* fixture(root, agent);
      const reports = yield* f.run(
        Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.registerPurpose({
            sessionId,
            projectPath: "/project",
            purpose: "delegated",
            createdPurpose: "delegated",
          });
          yield* storage.registerSpawn({
            sessionId,
            projectPath: "/project",
            workingDirectory: "/project",
            requester: cakeChat,
            reportDelivered: true,
            handoffSettled: true,
          });
          yield* runtimeRecovery.initialize();
          yield* runtimeRecovery.initialize();
          return (yield* storage.state()).turns;
        }),
      );
      expect(reports).toEqual([
        expect.objectContaining({
          sessionId,
          senderSessionId: CAKE_CHAT_SESSION_ID,
          reported: false,
          resultDelivery: "reply",
          outcome: "failed",
          report: { outcome: "failed", text: expect.stringContaining("That work is lost") },
        }),
      ]);
      expect(yield* f.journal()).toMatchObject({ state: "failed", background: "lost" });
      // Nothing keeps it open, and nothing was sent to its agent.
      yield* agent.eventually(() => agent.open() === 0, "the runtime to close");
      expect(agent.calls.submits).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.live("delivers the updates that Cake held back for it", () =>
    Effect.gen(function* () {
      const f = yield* fixture(yield* temporaryRoot);
      yield* f.launch("First question");
      yield* f.agent.closed;
      yield* f.run(
        Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.deferReferenceNotice({
            id: "00000000-0000-4000-8000-0000000000d1",
            recipientSessionId: sessionId,
            text: "A worker finished",
          });
          yield* storage.saveUpdateBatch({
            recipientSessionId: sessionId,
            openedAt: "2026-01-01T00:00:00.000Z",
            dueAt: "2026-01-01T00:00:00.000Z",
          });
          yield* runUpdatePass;
          expect((yield* storage.state()).updateBatches ?? []).toEqual([]);
        }),
      );
      expect(f.agent.calls.submits).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});
