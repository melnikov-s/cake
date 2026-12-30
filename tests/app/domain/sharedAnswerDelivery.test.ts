import assert from "node:assert/strict";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { milestones } from "../../helpers/milestones";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { describe, expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { parseCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import type { ResultDelivery } from "../../../src/contracts/conversations/result-delivery";
import * as agentControl from "../../../src/domain/application/agentControl";
import * as runtimeRecovery from "../../../src/domain/project-sessions/runtimeRecovery";
import * as projectSessionOperations from "../../../src/domain/project-sessions/projectSessionOperations";
import * as sessionFamilies from "../../../src/domain/session-families/sessionFamilies";
import type {
  CakeIntegration,
  InputReceipt,
  IntegrationInput,
  IntegrationPart,
} from "../../../src/integration-sdk";
import { IntegrationSessionsLive } from "../../../src/layers/IntegrationSessions";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { makeRuntimeRecoveryStorageLive } from "../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../../src/services/storage/SessionFamilyStorage";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import { makeIntegrationStorageLive } from "../helpers/integrationStorage";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";

const worker = "00000000-0000-4000-8000-0000000000a1";
const projectChat = projectChatSessionId("/project");
const location = {
  projectPath: "/project",
  projectName: "Project",
  workingDirectory: "/project",
  sessionDirectory: "/cake/sessions",
  resolvedSessionDirectory: "/cake/resolved",
};
const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

/**
 * Answers like Claude and Antigravity do: steering joins the running turn, one reply names every
 * input it answers, and each of them settles by itself. Queued messages wait for a turn of their
 * own. It never finishes by itself, and its conversation outlives the backend.
 */
const scriptedWorker = () => {
  const parts: IntegrationPart[] = [];
  const receipts = new Map<string, InputReceipt>();
  const waiting: IntegrationInput[] = [];
  let running: string[] = [];
  let emit: Parameters<CakeIntegration["open"]>[0]["emit"] = () => undefined;
  const snapshot = () => ({
    messages: [],
    parts: [...parts],
    streaming: running.length > 0,
    activeTurnIds: [...running],
  });
  const read = ({ turnId, text }: IntegrationInput) => {
    receipts.set(turnId, "consumed");
    running.push(turnId);
    parts.push({
      kind: "text",
      id: turnId,
      entryId: turnId,
      role: "user",
      turnId,
      text,
      status: "complete",
    });
    emit({ type: "snapshot", snapshot: snapshot() });
  };
  const integration: CakeIntegration = {
    id: "scripted",
    name: "Scripted",
    capabilities: { receipts: true, queue: true, steer: true, recover: true },
    create: async ({ sessionId }) => `scripted://${sessionId}`,
    history: { inspect: async () => snapshot() },
    async open(request) {
      emit = request.emit;
      return {
        snapshot: async () => snapshot(),
        async submit(input) {
          if (!running.length || input.delivery === "steer") return read(input);
          waiting.push(input);
          receipts.set(input.turnId, "pending");
        },
        stop: async () => undefined,
        receipt: async (turnId) => receipts.get(turnId),
        recover: async () => undefined,
        queue: {
          list: async () => [...waiting],
          remove: async () => undefined,
          move: async () => undefined,
        },
        async close() {
          emit = () => undefined;
        },
      };
    },
  };
  return {
    integration,
    /** One reply to everything the turn read. Then the first queued message gets its turn. */
    finish(text: string) {
      const turnIds = running;
      running = [];
      parts.push({
        kind: "text",
        id: `reply:${turnIds[0]}`,
        entryId: `reply:${turnIds[0]}`,
        role: "assistant",
        text,
        status: "complete",
        responseToTurnIds: turnIds,
      });
      emit({ type: "snapshot", snapshot: snapshot() });
      for (const turnId of turnIds)
        emit({ type: "settled", turnId, outcome: "complete", result: text });
      const next = waiting.shift();
      if (next) read(next);
    },
  };
};

/** Reads every message at once, and records what woke it. */
const recordingChats = (wakes: Array<{ chat: string; text: string }>): CakeIntegration => {
  const receipts = new Map<string, InputReceipt>();
  return {
    id: "pi",
    name: "Chats",
    capabilities: { receipts: true },
    open: async ({ sessionId, emit }) => ({
      snapshot: async () => ({ messages: [], streaming: false }),
      async submit({ turnId, text }) {
        receipts.set(turnId, "consumed");
        wakes.push({ chat: sessionId, text: parseCrossSessionMessage(text)?.text ?? text });
        emit({ type: "settled", turnId, outcome: "complete" });
      },
      stop: async () => undefined,
      receipt: async (turnId) => receipts.get(turnId),
      close: async () => undefined,
    }),
  };
};

/** One backend lifetime. A second one over the same root and worker is a restarted Cake. */
const backend = Effect.fn("SharedAnswerTest.backend")(function* (
  root: string,
  agent: ReturnType<typeof scriptedWorker>,
) {
  /** What each chat was woken with. */
  const wakes: Array<{ chat: string; text: string }> = [];
  const settled: string[] = [];
  const turns = milestones();
  const hooks = { afterSettlement: (_count: number): Effect.Effect<void> => Effect.void };
  const registry = makeIntegrationRegistry(recordingChats(wakes));
  yield* registry.register(agent.integration);
  const state = join(root, "state");
  const families = Layer.effect(
    SessionFamilyStorage,
    Effect.map(SessionFamilyStorage, (storage) => ({
      ...storage,
      settleTurn: (...args: Parameters<typeof storage.settleTurn>) =>
        storage.settleTurn(...args).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const count = settled.push(args[0]);
              turns.changed();
              return hooks.afterSettlement(count);
            }),
          ),
        ),
    })),
  ).pipe(
    Layer.provide(makeSessionFamilyStorageLive(join(state, "session-families.json"))),
    Layer.provide(platform),
  );
  const base = Layer.mergeAll(
    AgentControlTestLive,
    makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
    families,
    SessionCatalogChanges.layer,
    fakeApplicationState(
      {},
      {
        ...defaultApplicationState(),
        projects: [
          {
            path: "/project",
            name: "Project",
            addedAt: "2026-01-01T00:00:00.000Z",
            lastOpenedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    ),
    fakeManagedWorktrees(),
    fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
    makeIntegrationStorageLive(state).pipe(Layer.provide(platform)),
    Layer.succeed(IntegrationRegistry, registry),
    Layer.succeed(CakeChatConfiguration, {
      location: { workingDirectory: "/home", sessionDirectory: "/chat" },
      agentDirectory: "/cake",
    }),
    platform,
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: () => Effect.die("Every session here belongs to an integration"),
    }).pipe(
      Layer.provideMerge(makeRuntimeRecoveryStorageLive(state).pipe(Layer.provide(platform))),
    ),
  );
  const context = yield* Layer.build(IntegrationSessionsLive.pipe(Layer.provideMerge(base)));
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.scoped, Effect.provide(context));
  const deliver = run(sessionFamilies.runPass());
  return {
    wakes,
    hooks,
    settled,
    run,
    deliver,
    state: run(Effect.flatMap(SessionFamilyStorage, (storage) => storage.state())),
    open: run(
      projectSessionOperations.acquireTarget(location, worker, true, {
        integration: "scripted",
        provider: "",
        modelId: "",
        thinkingLevel: "off",
        fastMode: false,
      }),
    ),
    /** A chat asks the worker something. */
    ask: (
      text: string,
      resultDelivery: ResultDelivery,
      delivery: "prompt" | "steer" | "queue",
      chat: string = projectChat,
    ) =>
      run(
        agentControl.invoke(
          "sessions.send",
          { sessionId: worker, text, delivery, resultDelivery },
          { kind: "cake-chat", sessionId: chat, title: "Chat" },
        ),
      ),
    /** What Cake does with unfinished work when it starts, before it delivers anything. */
    restart: run(
      Effect.gen(function* () {
        const bindings = yield* SessionBindingStorage;
        yield* sessionFamilies.initialize(
          location.sessionDirectory,
          location.resolvedSessionDirectory,
          (sessionId, turnId) =>
            Effect.map(
              bindings.get(sessionId),
              (binding) =>
                binding?.pendingTurns?.some(
                  (input) => turnId === undefined || input.turnId === turnId,
                ) === true,
            ),
        );
        yield* runtimeRecovery.initialize();
      }),
    ),
    settlements: Effect.fn("SharedAnswerTest.settlements")(function* (count: number) {
      yield* turns.until(
        Effect.sync(() => settled.length),
        (n) => n >= count,
      );
      assert.equal(settled.length, count, "settled turns");
    }),
  };
});

const temporaryRoot = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
});
const answer = "The build fails because the lockfile is stale. I updated it and the build passes.";
const scenario = <E>(
  name: string,
  test: (
    b: Effect.Success<ReturnType<typeof backend>>,
    agent: ReturnType<typeof scriptedWorker>,
  ) => Effect.Effect<void, E>,
) =>
  it.live(name, () =>
    Effect.gen(function* () {
      const agent = scriptedWorker();
      const b = yield* backend(yield* temporaryRoot, agent);
      yield* b.open;
      yield* test(b, agent);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

/** The report each chat was woken with, without Cake's wording around it. */
const wokenBy = (b: Effect.Success<ReturnType<typeof backend>>, text = answer) =>
  b.wakes.flatMap((wake) => (wake.text.includes(text) ? [wake.chat] : []));

describe("one integration reply that answers several messages", () => {
  scenario("wakes the chat that sent them once", (b, agent) =>
    Effect.gen(function* () {
      yield* b.ask("Why does the build fail?", "reply", "prompt");
      yield* b.ask("Please fix it too.", "reply", "steer");
      agent.finish(answer);
      yield* b.settlements(2);
      yield* b.deliver;
      expect(b.wakes).toHaveLength(1);
      expect(wokenBy(b)).toEqual([projectChat]);
      yield* b.deliver;
      expect(b.wakes).toHaveLength(1);
      const { turns, completionInbox } = yield* b.state;
      // Both messages are answered, and the chat has one result to decide about.
      expect(turns).toEqual([]);
      expect(completionInbox).toHaveLength(1);
    }),
  );

  scenario("lists the result once in the digest when nobody waits for it", (b, agent) =>
    Effect.gen(function* () {
      yield* b.ask("Why does the build fail?", "notification", "prompt");
      yield* b.ask("Please fix it too.", "notification", "steer");
      agent.finish(answer);
      yield* b.settlements(2);
      yield* b.deliver;
      yield* b.deliver;
      const { turns, completionInbox, coordinatorDigest } = yield* b.state;
      expect(b.wakes).toEqual([]);
      expect(turns).toEqual([]);
      expect(coordinatorDigest).toHaveLength(1);
      expect(completionInbox).toHaveLength(1);
    }),
  );

  for (const [first, second] of [
    ["notification", "reply"],
    ["reply", "notification"],
  ] as const)
    scenario(`wakes the chat once when it asked for ${first}, then ${second}`, (b, agent) =>
      Effect.gen(function* () {
        yield* b.ask("Why does the build fail?", first, "prompt");
        yield* b.ask("Please fix it too.", second, "steer");
        // A delivery pass can run at any moment, so also between the two settlements.
        b.hooks.afterSettlement = () => b.deliver.pipe(Effect.orDie);
        agent.finish(answer);
        yield* b.settlements(2);
        yield* b.deliver;
        yield* b.deliver;
        const { turns, completionInbox, coordinatorDigest } = yield* b.state;
        expect(wokenBy(b)).toEqual([projectChat]);
        expect(b.wakes).toHaveLength(1);
        expect(turns).toEqual([]);
        expect(coordinatorDigest ?? []).toEqual([]);
        expect(completionInbox).toHaveLength(1);
      }),
    );

  scenario("stays quiet when one message wanted a notification and the other nothing", (b, agent) =>
    Effect.gen(function* () {
      yield* b.ask("Why does the build fail?", "notification", "prompt");
      yield* b.ask("The lockfile changed yesterday.", "ignore", "steer");
      agent.finish(answer);
      yield* b.settlements(2);
      yield* b.deliver;
      const { turns, coordinatorDigest } = yield* b.state;
      expect(b.wakes).toEqual([]);
      expect(turns).toEqual([]);
      expect(coordinatorDigest).toHaveLength(1);
    }),
  );

  scenario("delivers to each of two chats", (b, agent) =>
    Effect.gen(function* () {
      yield* b.ask("Why does the build fail?", "reply", "prompt", CAKE_CHAT_SESSION_ID);
      yield* b.ask("Please fix it too.", "reply", "steer", projectChat);
      yield* b.ask("Is it fixed on main?", "reply", "steer", CAKE_CHAT_SESSION_ID);
      agent.finish(answer);
      yield* b.settlements(3);
      yield* b.deliver;
      yield* b.deliver;
      expect(wokenBy(b).toSorted()).toEqual([CAKE_CHAT_SESSION_ID, projectChat].toSorted());
      expect(b.wakes).toHaveLength(2);
      expect((yield* b.state).turns).toEqual([]);
    }),
  );

  scenario("answers a message that the turn did not read separately", (b, agent) =>
    Effect.gen(function* () {
      yield* b.ask("Why does the build fail?", "reply", "prompt");
      yield* b.ask("Please fix it too.", "reply", "steer");
      yield* b.ask("Then update the changelog.", "reply", "queue");
      agent.finish(answer);
      yield* b.settlements(2);
      yield* b.deliver;
      yield* b.deliver;
      expect(wokenBy(b)).toEqual([projectChat]);
      expect((yield* b.state).turns).toMatchObject([{ reported: false }]);
      const later = "The changelog now has an entry about the lockfile, under Fixed.";
      agent.finish(later);
      yield* b.settlements(3);
      yield* b.deliver;
      yield* b.deliver;
      expect(b.wakes).toHaveLength(2);
      expect(wokenBy(b, later)).toEqual([projectChat]);
      expect((yield* b.state).turns).toEqual([]);
    }),
  );

  for (const moment of ["before the result was delivered", "between the settlements"] as const)
    it.live(`still wakes the chat once if Cake restarts ${moment}`, () =>
      Effect.gen(function* () {
        const root = yield* temporaryRoot;
        const agent = scriptedWorker();
        yield* Effect.gen(function* () {
          const b = yield* backend(root, agent);
          yield* b.open;
          yield* b.ask("Why does the build fail?", "notification", "prompt");
          yield* b.ask("Please fix it too.", "reply", "steer");
          if (moment === "between the settlements")
            // Cake ends here, so nothing after the first settlement happens any more.
            b.hooks.afterSettlement = () => Effect.never;
          agent.finish(answer);
          yield* b.settlements(moment === "between the settlements" ? 1 : 2);
          expect(b.wakes).toEqual([]);
        }).pipe(Effect.scoped);
        const b = yield* backend(root, agent);
        yield* b.restart;
        if (moment === "between the settlements") yield* b.settlements(1);
        yield* b.deliver;
        yield* b.deliver;
        expect(wokenBy(b)).toEqual([projectChat]);
        expect(b.wakes).toHaveLength(1);
        const { turns, completionInbox } = yield* b.state;
        expect(turns).toEqual([]);
        expect(completionInbox).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    );
});
