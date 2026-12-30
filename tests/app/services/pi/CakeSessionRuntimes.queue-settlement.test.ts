import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import {
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import {
  Context,
  Deferred,
  Effect,
  FileSystem,
  Fiber,
  Layer,
  Option,
  PlatformError,
  Queue,
  Stream,
} from "effect";
import { describe } from "vitest";
import { makeCakeSessionRuntimesLayer } from "../../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../../src/services/integrations/CakeSessionRuntimes";
import { createCakeSessionRuntimeTurnController } from "../../../../src/services/pi/runtime/cake-session-runtime-turn-controller";
import {
  makeRuntimeRecoveryStorageLive,
  RuntimeRecoveryStorage,
  type RuntimeRecoveryInput,
  type RuntimeRecoveryRecord,
} from "../../../../src/services/storage/RuntimeRecoveryStorage";
import { fakeRuntime, options } from "../../helpers/piRuntimeFixture";
import { fixtureModel } from "../../../fixtures/pi-model";
import { addResponseModeReminder } from "../../../../src/contracts/conversations/response-mode-reminders";
import { passiveNoticeContext } from "../../../../src/contracts/conversations/passive-notice";
import type { InternalInput } from "../../../../src/contracts/conversations/internal-input";

import { currentPiOptions, makePiIntegration } from "../../../../src/services/pi/integration";
import { PiModels } from "../../../../src/services/pi/PiModels";
import { ProjectSessionConfiguration } from "../../../../src/services/project-sessions/ProjectSessionConfiguration";

type Settlement = Parameters<NonNullable<CakeSessionRuntimeAcquireOptions["onTurnSettled"]>>[0];
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const input = (turnId: string): RuntimeRecoveryInput => ({
  turnId,
  text: turnId,
  delivery: "follow-up",
  attachments: [],
  markdown: false,
});

const humanInput = (turnId: string): RuntimeRecoveryInput => {
  const userText = `Keep my exact ${turnId} draft.\n\nIncluding this paragraph.`;
  const notices = [
    {
      id: "passive-result",
      text: "Background review finished",
      crossSession: {
        version: 1 as const,
        messageId: "00000000-0000-4000-8000-000000000001",
        threadId: "00000000-0000-4000-8000-000000000002",
        sequence: 1,
        expectsResponse: false,
        sender: { sessionId: "worker", title: "Review", kind: "project-session" as const },
      },
    },
  ];
  return {
    ...input(turnId),
    delivery: "prompt",
    text: `${userText}\n\n${passiveNoticeContext(notices)}`,
    markdown: true,
    attachments: [
      {
        kind: "input",
        id: "00000000-0000-4000-8000-000000000003",
        name: "context.txt",
        mimeType: "text/plain",
        byteLength: 20,
      },
    ],
    internal: { _tag: "UserWithReminders", text: userText, userText, notices },
  };
};

// Keep Cake's runtime, turn controller, completion correlations and durable journal
// real. Only the Pi execution boundary is controlled by explicit release signals.
const fixture = Effect.fn("QueueSettlement.fixture")(function* (
  setup: {
    stoppedRecord?: RuntimeRecoveryRecord;
    abortCleanup?: Deferred.Deferred<void>;
    queuedDelivery?: Deferred.Deferred<void>;
    admitTurn?: CakeSessionRuntimeAcquireOptions["admitTurn"];
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-queue-settlement-" });
  let failNextSave = false;
  const storageLayer = makeRuntimeRecoveryStorageLive(directory).pipe(
    Layer.provide(
      Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        rename: (source, target) => {
          if (!failNextSave) return fs.rename(source, target);
          failNextSave = false;
          return Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "rename",
            }),
          );
        },
      }),
    ),
  );
  const storage = Context.get(yield* Layer.build(storageLayer), RuntimeRecoveryStorage);
  if (setup.stoppedRecord) yield* storage.update(setup.stoppedRecord);
  const activity = yield* Queue.unbounded<void>();
  const restorations = yield* Queue.unbounded<string>();
  const settlements = yield* Queue.unbounded<Settlement>();
  const deliveries = yield* Queue.unbounded<string>();
  const cleanupSettled = yield* Deferred.make<void>();
  const consumed = new Set<string>();
  const outcomes: Settlement[] = [];
  let release = Deferred.makeUnsafe<void>();
  let streaming = false;
  let steering: string[] = [];
  let followUp: string[] = [];
  let aborts = 0;
  let failNextRun = false;
  let consumeBeforeRemove = false;
  const settings = SettingsManager.inMemory();
  const sessionManager = SessionManager.inMemory("/project");
  const session = {
    agent: {
      steer: (text: string) => steering.push(text),
      clearSteeringQueue: () => {
        steering = [];
      },
      peekQueuedMessages: () => (steering.length ? steering : followUp),
    },
    model: { ...fixtureModel, input: ["text", "image"] },
    settingsManager: settings,
    sessionManager,
    get isStreaming() {
      return streaming;
    },
    isCompacting: false,
    isBashRunning: false,
    getSteeringMessages: () => steering,
    getFollowUpMessages: () => followUp,
    clearQueue: () => {
      const previous = { steering, followUp };
      steering = [];
      followUp = [];
      return previous;
    },
    steer: async (text: string) => {
      steering.push(text);
    },
    followUp: async (text: string) => {
      followUp.push(text);
    },
    prompt: async (text: string, opts?: { streamingBehavior?: string }) => {
      if (streaming) {
        (opts?.streamingBehavior === "steer" ? steering : followUp).push(text);
        Queue.offerUnsafe(deliveries, text);
        if (setup.queuedDelivery) await Effect.runPromise(Deferred.await(setup.queuedDelivery));
        return;
      }
      if (failNextRun) throw new Error("Promoted run preparation failed");
      streaming = true;
      release = Deferred.makeUnsafe<void>();
      const turnId = controller.consumeUserMessage(text);
      if (turnId) consumed.add(turnId);
      sessionManager.appendMessage({ role: "user", content: text, timestamp: 0 });
      Queue.offerUnsafe(deliveries, text);
      await Effect.runPromise(Deferred.await(release));
      streaming = false;
      controller.settleTurn();
    },
    abort: async () => {
      aborts += 1;
      streaming = false;
      Deferred.doneUnsafe(release, Effect.void);
      if (setup.abortCleanup) await Effect.runPromise(Deferred.await(setup.abortCleanup));
    },
  } as unknown as AgentSession;
  const controller = createCakeSessionRuntimeTurnController({
    session,
    isDisposed: () => false,
    allowInputCommands: false,
    beforeIdleTurn: async () => undefined,
    withResponseRetries: (operation) => operation(),
    cancelResponseRetries: () => undefined,
    recovery: { onUserInput: () => undefined, onAbort: () => undefined },
    deliverTrackedUserMessage: (_content, _markdown, deliver) => deliver(),
    syncQueuedParts: () => undefined,
    emitPart: () => undefined,
    emitSnapshot: async () => undefined,
    emitSnapshotInBackground: () => undefined,
    onAbortSettled: () => Deferred.doneUnsafe(cleanupSettled, Effect.void),
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => controller.dispose()));
  const context = yield* Layer.build(
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (runtimeOptions) =>
        Effect.succeed({
          ...fakeRuntime(runtimeOptions, () => controller.dispose()),
          prompt: (
            text,
            delivery,
            attachments,
            markdown,
            turnId,
            presentation,
            _title,
            response,
            internal,
          ) =>
            controller.prompt(
              text,
              delivery,
              attachments,
              markdown,
              turnId,
              presentation,
              response,
              internal,
            ),
          toolPrune: () =>
            controller.withToolPruning(async () => ({
              sessionId: "session-1",
              sessionFile: "/project/session.jsonl",
            })),
          restoreInput: (value) => {
            const completion = controller.restorePending({
              ...value,
              attachments: [...value.attachments],
            });
            Queue.offerUnsafe(restorations, value.turnId);
            return completion;
          },
          pendingMessages: controller.pendingMessages,
          pendingRecoveryInputs: controller.pendingRecoveryInputs,
          executingTurnIds: controller.executingTurnIds,
          hasConsumedInput: (id) => consumed.has(id),
          reorderPendingMessage: controller.reorderPendingMessage,
          updateQueuedMessage: controller.updateQueuedMessage,
          steerQueuedMessage: controller.steerQueuedMessage,
          removeQueuedMessage: async (id) => {
            if (consumeBeforeRemove) {
              consumeBeforeRemove = false;
              // Pi splices its first equal row at message_start, emits queue_update
              // synchronously, then reports consumption at message_end.
              const next = followUp.shift()!;
              controller.queueChanged();
              controller.queuedParts();
              const turnId = controller.consumeUserMessage(next);
              if (turnId) consumed.add(turnId);
            }
            return controller.removeQueuedMessage(id);
          },
          clearQueue: controller.clearQueue,
          sendQueuedMessageNow: controller.sendQueuedMessageNow,
          abort: controller.abort,
          waitForStop: controller.waitForStop,
        }),
    }).pipe(Layer.provide(Layer.succeed(RuntimeRecoveryStorage, storage))),
  );
  const sessions = Context.get(context, CakeSessionRuntimes);
  const handle = yield* sessions.acquire({
    ...options(),
    admitTurn: setup.admitTurn,
    onTurnActivityChanged: Queue.offer(activity, undefined),
    onTurnSettled: (event) =>
      Effect.sync(() => {
        outcomes.push(event);
        Queue.offerUnsafe(settlements, event);
      }),
  });
  const submit = Effect.fn("QueueSettlement.submit")(function* (
    value: RuntimeRecoveryInput,
    verifyDelivery: (content: string) => void = (content) => assert.equal(content, value.text),
  ) {
    yield* handle.submit(value);
    yield* Queue.take(activity); // admission
    const delivered = yield* Queue.take(deliveries);
    verifyDelivery(delivered);
  });
  const settled = Effect.fn("QueueSettlement.settled")(function* (turnId: string, outcome: string) {
    const event = yield* Queue.take(settlements);
    assert.equal(event.turnId, turnId);
    assert.equal(event.outcome, outcome);
    yield* Queue.take(activity); // after journal cleanup, not just the callback
  });
  const partId = Effect.fn("QueueSettlement.partId")(function* (text: string) {
    const item = (yield* handle.pendingMessages()).items.find((item) => item.text === text);
    assert.ok(item?.partId);
    return item.partId;
  });
  // A fresh storage instance reads the persisted record, not the live cache.
  const reopened = () =>
    Effect.flatMap(RuntimeRecoveryStorage, (next) => next.get("session-1")).pipe(
      Effect.provide(Layer.fresh(storageLayer)),
    );
  return {
    sessions,
    handle,
    submit,
    settled,
    partId,
    reopened,
    pendingRecoveryInputs: controller.pendingRecoveryInputs,
    consumeBeforeRemove: () => {
      consumeBeforeRemove = true;
    },
    failNextSave: () => {
      failNextSave = true;
    },
    outcomes,
    settings,
    aborts: () => aborts,
    nextSettlement: () => Queue.take(settlements),
    nextDelivery: () => Queue.take(deliveries),
    pollDelivery: () => Queue.poll(deliveries),
    nextRestoration: () => Queue.take(restorations),
    cleanupSettled: Deferred.await(cleanupSettled),
    finish: () => Deferred.succeed(release, undefined),
    failNextRun: () => {
      failNextRun = true;
    },
  };
});

describe("CakeSessionRuntimes queue settlement", () => {
  it.effect(
    "Pi SDK reopens an active session, steers and edits one queue, and never recovers withdrawn input",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const { sessions } = f;
        const pi = yield* makePiIntegration(sessions).pipe(
          Effect.provide(Layer.mock(PiModels, {})),
          Effect.provideService(ProjectSessionConfiguration, {
            agentDirectory: "/agent",
            sessionDirectory: "/sessions",
            resolvedSessionDirectory: "/resolved",
          }),
        );
        const blocked = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const scoped = pi.forSession(
          {
            ...(yield* currentPiOptions(sessions, "session-1")),
            admitTurn: (input, accept) =>
              input.text !== "timed out"
                ? accept
                : Deferred.succeed(blocked, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(accept),
                  ),
          },
          yield* Effect.scope,
        );
        const open = () =>
          Effect.promise(() =>
            scoped.open({
              sessionId: "session-1",
              nativeRef: "session-1",
              integrationId: "pi",
              host: { resources: async () => ({ instructions: "" }) },
              workingDirectory: "/project",
              emit: () => {},
            }),
          );
        const first = yield* open();
        const timeout = new AbortController();
        const expired = first
          .submit(
            { turnId: crypto.randomUUID(), delivery: "prompt", text: "timed out" },
            timeout.signal,
          )
          .then(
            () => false,
            () => true,
          );
        yield* Deferred.await(blocked);
        timeout.abort();
        yield* Deferred.succeed(release, undefined);
        assert.equal(yield* Effect.promise(() => expired), true);
        assert.equal(yield* f.reopened(), undefined);
        assert.ok(Option.isNone(yield* f.pollDelivery()));
        const active = {
          turnId: crypto.randomUUID(),
          delivery: "prompt" as const,
          text: "running",
        };
        assert.equal(yield* Effect.promise(() => first.submit(active)), active.turnId);
        assert.equal(yield* f.nextDelivery(), "running");
        yield* Effect.promise(() => first.close());
        const session = yield* open();
        const { queue, receipt, recover, observe } = session;
        assert.ok(queue && receipt && recover && observe);
        const abort = new AbortController();
        const events = observe("lifecycle", abort.signal)[Symbol.asyncIterator]();
        const initial = yield* Effect.promise(() => events.next());
        assert.ok(
          !initial.done &&
            initial.value.type === "lifecycle" &&
            initial.value.event._tag === "Runtime",
        );
        assert.deepEqual(initial.value.event.activeTurnIds, [active.turnId]);
        abort.abort();
        assert.equal((yield* Effect.promise(() => events.next())).done, true);
        yield* Effect.promise(() => session.submit(active));
        assert.equal(yield* Effect.promise(() => receipt(active.turnId)), "consumed");
        const steer = {
          turnId: crypto.randomUUID(),
          delivery: "steer" as const,
          text: "change course",
        };
        const follow = {
          turnId: crypto.randomUUID(),
          delivery: "follow-up" as const,
          text: "next",
        };
        for (const value of [steer, follow]) {
          yield* Effect.promise(() => session.submit(value));
          assert.equal(yield* f.nextDelivery(), value.text);
          assert.equal(
            yield* Effect.promise((): ReturnType<typeof receipt> => receipt(value.turnId)),
            "pending",
          );
        }
        const listed = yield* Effect.promise(() => queue.list());
        assert.deepEqual(
          listed.map(({ turnId, text, delivery }) => ({ turnId, text, delivery })),
          [steer, follow],
        );
        assert.ok(!session.extensions?.includes("pendingMessages"));
        const steerItem = listed[0]?.metadata?.itemId;
        const followPart = listed[1]?.metadata?.partId;
        assert.equal(listed[1]?.metadata?.queueText, follow.text);
        assert.ok(typeof steerItem === "string" && typeof followPart === "string");
        const edit = queue.edit;
        assert.ok(edit);
        yield* Effect.promise(() => edit(followPart, "revised"));
        assert.equal(
          (yield* f.reopened())?.inputs.find((item) => item.turnId === follow.turnId)?.text,
          "revised",
        );
        yield* Effect.promise(() => queue.remove(steerItem));
        assert.equal(yield* Effect.promise(() => receipt(steer.turnId)), "canceled");
        yield* Effect.promise(() => session.stop());
        assert.equal((yield* f.reopened())?.state, "stopped");
        yield* Effect.promise(() => recover([steer], true));
        const restored = yield* Effect.promise(() => queue.list());
        assert.deepEqual(
          restored.map(({ turnId, text, delivery }) => ({ turnId, text, delivery })),
          [{ ...follow, text: "revised" }],
        );
        assert.equal(restored[0]?.metadata?.queueText, "revised");
        yield* Effect.promise(() => session.close());
      }).pipe(Effect.provide(platform)),
  );
  it.effect(
    "does not withdraw an identical successor when Pi consumes the selected input after dispatch",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const pi = yield* makePiIntegration(f.sessions).pipe(
          Effect.provide(Layer.mock(PiModels, {})),
          Effect.provideService(ProjectSessionConfiguration, {
            agentDirectory: "/agent",
            sessionDirectory: "/sessions",
            resolvedSessionDirectory: "/resolved",
          }),
        );
        const scoped = pi.forSession(
          yield* currentPiOptions(f.sessions, "session-1"),
          yield* Effect.scope,
        );
        const session = yield* Effect.promise(() =>
          scoped.open({
            sessionId: "session-1",
            nativeRef: "session-1",
            integrationId: "pi",
            host: { resources: async () => ({ instructions: "" }) },
            workingDirectory: "/project",
            emit: () => {},
          }),
        );
        const q = session.queue;
        assert.ok(q);
        yield* f.submit(input("active"));
        for (const id of ["selected", "successor"])
          yield* f.submit({ ...input(id), text: "identical" });
        const [first, second] = (yield* f.handle.pendingMessages(true)).items;
        assert.ok(first && second && first.partId !== second.partId);
        f.consumeBeforeRemove();
        const failure = yield* Effect.flip(Effect.tryPromise(() => q.remove(first.itemId)));
        assert.match(String(failure.cause), /no longer available/);
        const remaining = (yield* f.handle.pendingMessages(true)).items;
        assert.deepEqual(remaining, [{ ...second, partId: first.partId, position: 1 }]);
        assert.equal(remaining[0]?.inputId, "successor");
        assert.deepEqual(
          f.pendingRecoveryInputs().map((item) => item.turnId),
          ["successor"],
        );
        assert.ok(!(yield* f.reopened())?.canceledInputIds?.length);
        yield* f.finish();
        const settled = yield* Effect.all([f.nextSettlement(), f.nextSettlement()]);
        assert.deepEqual(settled.map((event) => [event.turnId, event.outcome]).sort(), [
          ["active", "complete"],
          ["selected", "complete"],
        ]);
        yield* Effect.promise(() => session.close());
      }).pipe(Effect.provide(platform)),
  );
  it.effect("cancels only the selected completion and journal entry among identical inputs", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.submit(input("active"));
      for (const id of ["first", "second"]) yield* f.submit({ ...input(id), text: "identical" });
      const [first, second] = (yield* f.handle.pendingMessages(true)).items;
      assert.ok(first && second);
      yield* f.handle.removeQueuedMessage(second.itemId);
      yield* f.settled("second", "aborted");
      assert.deepEqual((yield* f.handle.pendingMessages(true)).items, [first]);
      assert.deepEqual((yield* f.reopened())?.canceledInputIds, ["second"]);
    }).pipe(Effect.provide(platform)),
  );
  it.effect("edits, steers and reorders mixed metadata queues through real recovery storage", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const reminder: RuntimeRecoveryInput = {
        ...input("reminder"),
        text: "review this",
        internal: {
          _tag: "UserWithReminders",
          text: "review this",
          userText: "review this",
          notices: [],
          updates: [
            {
              id: "update",
              text: "background result",
              source: { title: "worker", href: "cake://session/worker" },
            },
          ],
          reportNotices: [],
        },
        attachments: [
          {
            kind: "input",
            id: "00000000-0000-4000-8000-000000000001",
            name: "context.txt",
            mimeType: "text/plain",
            byteLength: 20,
          },
        ],
        markdown: true,
        presentationMode: "browser",
        responseMode: "voice",
      };
      for (const value of [
        input("active"),
        input("plain-1"),
        reminder,
        input("plain-2"),
        { ...reminder, turnId: "reminder-2" },
      ])
        yield* f.submit(value, (delivered) => {
          if (value.internal) assert.match(delivered, /review this/);
          else
            assert.equal(
              delivered,
              value.turnId === "plain-2" ? addResponseModeReminder(value.text, "text") : value.text,
            );
        });
      const before = yield* f.reopened();
      assert.ok(before);
      assert.equal(Object.hasOwn(f.pendingRecoveryInputs()[0] ?? {}, "internal"), false);
      yield* f.handle.updateQueuedMessage(yield* f.partId("plain-1"), "edited plain");
      // Attachments and response reminders affect visible content, so locate the reminder by its stable item order.
      const reminderPart = (yield* f.handle.pendingMessages()).items[1]?.partId;
      assert.ok(reminderPart);
      yield* f.handle.updateQueuedMessage(reminderPart, "edited reminder");
      yield* f.handle.steerQueuedMessage(yield* f.partId("plain-2"));
      const last = (yield* f.handle.pendingMessages()).items.at(-1);
      assert.ok(last);
      yield* f.handle.reorderPendingMessage({ itemId: last.itemId, position: 1 });
      const after = yield* f.reopened();
      assert.ok(after);
      const byId = new Map(before.inputs.map((entry) => [entry.turnId, entry]));
      assert.deepEqual(
        after.inputs,
        ["active", "plain-2", "reminder-2", "plain-1", "reminder"].map((id) => {
          const original = byId.get(id);
          assert.ok(original);
          if (id === "plain-2") return { ...original, delivery: "steer" };
          if (id === "plain-1") return { ...original, text: "edited plain" };
          if (id === "reminder")
            return {
              ...original,
              text: "edited reminder",
              internal: {
                ...reminder.internal,
                text: "edited reminder",
                userText: "edited reminder",
              },
            };
          return original;
        }),
      );
      assert.deepEqual(after.canceledInputIds, []);
      yield* f.finish();
      yield* f.settled("active", "complete");
      yield* f.handle.clearQueue();
      for (const id of ["plain-1", "reminder", "plain-2", "reminder-2"])
        yield* f.settled(id, "aborted");
    }).pipe(Effect.provide(platform)),
  );

  it.effect("rejects a withdrawal after live removal if the recovery journal write fails", () =>
    Effect.gen(function* () {
      // Keep turn settlement from doing its own journal write until after the
      // native edit gate observes the injected storage failure.
      const queuedDelivery = yield* Deferred.make<void>();
      const f = yield* fixture({ queuedDelivery });
      yield* f.submit(input("active"));
      yield* f.submit(input("withdrawn"));
      const [item] = (yield* f.handle.pendingMessages()).items;
      assert.ok(item);
      f.failNextSave();
      const failure = yield* Effect.flip(f.handle.removeQueuedMessage(item.itemId)).pipe(
        Effect.ensuring(Deferred.succeed(queuedDelivery, undefined)),
      );
      assert.match(failure.message, /queue edit was applied.*recovery metadata could not be saved/);
      assert.deepEqual((yield* f.handle.pendingMessages()).items, []);
      yield* f.settled("withdrawn", "aborted");
    }).pipe(Effect.provide(platform)),
  );
  it.effect("reports applied-but-unsaved edits without replacing the last durable queue", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.submit(input("active"));
      yield* f.submit(input("held"));
      const saved = yield* f.reopened();
      f.failNextSave();
      const failure = yield* Effect.flip(f.handle.steerQueuedMessage(yield* f.partId("held")));
      assert.match(
        failure.message,
        /runtime queue edit was applied.*recovery metadata could not be saved/,
      );
      assert.match(failure.message, /check the current queue/);
      assert.match(failure.message, /Cannot rename recovery metadata/);
      assert.doesNotMatch(failure.message, /Restore this file and retry/);
      assert.equal((yield* f.handle.pendingMessages()).items[0]?.lane, "steering");
      assert.deepEqual(yield* f.reopened(), saved);
      assert.deepEqual(yield* f.handle.currentTurnIds(), ["active", "held"]);
      yield* f.finish();
      yield* f.settled("active", "complete");
      yield* f.handle.clearQueue();
      yield* f.settled("held", "aborted");
    }).pipe(Effect.provide(platform)),
  );

  it.effect("model handoff retains queued human turn IDs and recovery while continuing once", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.submit(input("active"));
      yield* f.submit(input("human-next"));
      const before = (yield* f.handle.pendingMessages()).items;
      const result = yield* f.handle.switchModel({
        provider: "fixture",
        modelId: "new",
        thinkingLevel: "off",
        fastMode: false,
      });
      assert.equal(result.status, "continued");
      yield* f.settled("active", "aborted");
      assert.equal(yield* f.nextDelivery(), "Continue.");
      const after = (yield* f.handle.pendingMessages()).items;
      assert.deepEqual(
        after.map((item) => [item.itemId, item.text]),
        before.map((item) => [item.itemId, item.text]),
      );
      const record = yield* f.reopened();
      assert.ok(record?.inputs.some((entry) => entry.turnId === "human-next"));
      assert.ok(!record?.canceledInputIds?.includes("human-next"));
    }).pipe(Effect.provide(platform)),
  );
  for (const cancel of ["remove", "clear"] as const) {
    it.effect(
      `${cancel} queued input while active preserves settlement and future automatic admissions`,
      () =>
        Effect.gen(function* () {
          const f = yield* fixture();
          yield* f.submit(input("active"));
          yield* f.submit(input("withdrawn"));
          if (cancel === "remove")
            yield* f.handle.removeQueuedMessage(yield* f.partId("withdrawn"));
          else yield* f.handle.clearQueue();
          yield* f.settled("withdrawn", "aborted");
          const record = yield* f.reopened();
          assert.equal(record?.state, "active");
          assert.deepEqual(
            record.inputs.map((item) => item.turnId),
            ["active"],
          );
          assert.deepEqual(record.canceledInputIds, ["withdrawn"]);
          assert.deepEqual(yield* f.handle.currentTurnIds(), ["active"]);
          yield* f.submit(input("automatic"));
          yield* f.finish();
          yield* f.settled("active", "complete");
          assert.equal((yield* f.reopened())?.state, "active");
          yield* f.handle.clearQueue();
          yield* f.settled("automatic", "aborted");
          assert.equal((yield* f.reopened())?.state, "complete");
          assert.deepEqual((yield* f.reopened())?.inputs, []);
        }).pipe(Effect.provide(platform)),
    );
  }

  for (const active of [true, false]) {
    it.effect(
      `explicit stop pauses recovery with ${active ? "active and queued" : "only queued"} input`,
      () =>
        Effect.gen(function* () {
          const f = yield* fixture();
          yield* f.submit(input("active"));
          yield* f.submit(input("held"));
          if (!active) {
            yield* f.finish();
            yield* f.settled("active", "complete");
          }
          yield* f.handle.abort({ by: "user" });
          if (active) yield* f.settled("active", "aborted");
          const record = yield* f.reopened();
          assert.equal(record?.state, "stopped");
          assert.deepEqual(
            record.inputs.map((item) => item.turnId),
            ["held"],
          );
          assert.match(
            (yield* Effect.flip(f.handle.submit(input("automatic")))).message,
            /needs user input/,
          );
          yield* f.handle.clearQueue();
          yield* f.settled("held", "aborted");
          assert.equal((yield* f.reopened())?.state, "stopped");
        }).pipe(Effect.provide(platform)),
    );
  }

  for (const active of [true, false]) {
    for (const reminders of [true, false]) {
      it.effect.each([false, true])(
        `stop preserves queued drafts and admits a human (active: ${active}, reminders: ${reminders}, prune first: %s)`,
        (pruneFirst) =>
          Effect.gen(function* () {
            const f = yield* fixture();
            yield* f.submit(input("active"));
            const queuedReminder = { ...humanInput("queued-1"), delivery: "follow-up" as const };
            yield* f.submit(queuedReminder, (content) => assert.match(content, /passive-result/));
            yield* f.submit(input("queued-2"));
            if (!active) {
              yield* f.finish();
              yield* f.settled("active", "complete");
            }
            const before = (yield* f.handle.pendingMessages()).items;
            yield* f.handle.abort({ by: "user" });
            if (active) yield* f.settled("active", "aborted");
            yield* f.cleanupSettled;
            if (pruneFirst) yield* f.handle.toolPrune("assistant-entry");
            const saved = yield* f.reopened();
            assert.equal(saved?.state, "stopped");
            assert.deepEqual(saved.inputs, [queuedReminder, input("queued-2")]);
            assert.deepEqual((yield* f.handle.pendingMessages()).items, before);
            const human = humanInput("human");
            const turnId = reminders
              ? yield* f.handle.submit(human)
              : yield* f.handle.prompt("Ordinary human draft");
            const delivered = yield* f.nextDelivery();
            if (reminders) assert.match(delivered, /passive-result/);
            else assert.equal(delivered, "Ordinary human draft");
            assert.deepEqual((yield* f.handle.pendingMessages()).items, before);
            const resumed = yield* f.reopened();
            assert.equal(resumed?.state, "active");
            assert.deepEqual(resumed.inputs.slice(0, 2), saved.inputs);
            if (reminders) assert.deepEqual(resumed.inputs[2], human);
            assert.deepEqual(resumed.canceledInputIds, saved.canceledInputIds);
            // Retrying a stable human admission must not replay it or its reminders.
            if (reminders) assert.equal(yield* f.handle.submit(human), turnId);
            assert.ok(Option.isNone(yield* f.pollDelivery()));
            yield* f.finish();
            yield* f.settled(turnId, "complete");
            assert.deepEqual((yield* f.reopened())?.inputs, saved.inputs);
            yield* f.handle.clearQueue();
            yield* f.settled("queued-1", "aborted");
            yield* f.settled("queued-2", "aborted");
          }).pipe(Effect.provide(platform)),
      );
    }
  }

  it.effect("stopped queues reject each control-only provenance without consuming drafts", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.submit(input("active"));
      yield* f.submit(input("held"));
      yield* f.handle.abort({ by: "user" });
      yield* f.settled("active", "aborted");
      yield* f.cleanupSettled;
      const saved = yield* f.reopened();
      const before = (yield* f.handle.pendingMessages()).items;
      const controls: (InternalInput | undefined)[] = [
        undefined,
        { _tag: "UpdateBatch", notices: [] },
        { _tag: "AttentionItem", todoId: "todo", title: "Attention" },
        {
          _tag: "AgentUpdate",
          update: {
            id: "update",
            text: "result",
            source: { title: "worker", href: "cake://session/worker" },
          },
        },
        { _tag: "WorkboardDelivery", boardId: "board", sequences: [1] },
        { _tag: "SubagentCompletion", details: { text: "result" } },
      ];
      for (const [index, internal] of controls.entries()) {
        const failure = yield* Effect.flip(
          f.handle.submit({
            ...input(`control-${index}`),
            text: "<system-reminder>Human-looking text is not provenance</system-reminder>",
            ...(internal ? { internal } : {}),
          }),
        );
        assert.match(failure.message, /needs user input/);
        assert.equal(
          failure.reason,
          internal?._tag === "SubagentCompletion" ? "stopped-subagent-parent" : undefined,
        );
      }
      assert.deepEqual(yield* f.reopened(), saved);
      assert.deepEqual((yield* f.handle.pendingMessages()).items, before);
      assert.ok(Option.isNone(yield* f.pollDelivery()));
      yield* f.handle.clearQueue();
      yield* f.settled("held", "aborted");
    }).pipe(Effect.provide(platform)),
  );

  it.effect(
    "returns the typed stopped outcome if Stop wins after a worker report passes preflight",
    () =>
      Effect.gen(function* () {
        const preflight = yield* Deferred.make<void>();
        const persist = yield* Deferred.make<void>();
        const f = yield* fixture({
          admitTurn: (input, accept) =>
            input.internal?._tag === "SubagentCompletion"
              ? Deferred.succeed(preflight, undefined).pipe(
                  Effect.andThen(Deferred.await(persist)),
                  Effect.andThen(accept),
                )
              : accept,
        });
        yield* f.submit(input("seed"));
        yield* f.finish();
        yield* f.settled("seed", "complete");
        const delivery = yield* f.handle
          .notifySubagentCompletion({ status: "aborted", error: "Worker stopped" }, "completion-id")
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(preflight);
        yield* f.handle.abort({ by: "user" });
        yield* Deferred.succeed(persist, undefined);
        const rejection = yield* Fiber.join(delivery);
        assert.equal(rejection.reason, "stopped-subagent-parent");
        assert.equal((yield* f.reopened())?.state, "stopped");
        assert.deepEqual((yield* f.reopened())?.inputs, []);
        assert.ok(Option.isNone(yield* f.pollDelivery()));
      }).pipe(Effect.provide(platform)),
  );

  it.effect("a human admitted during abort cleanup waits and concurrent retries run once", () =>
    Effect.gen(function* () {
      const cleanup = yield* Deferred.make<void>();
      const f = yield* fixture({ abortCleanup: cleanup });
      yield* f.submit(input("active"));
      yield* f.submit(input("held"));
      const before = (yield* f.handle.pendingMessages()).items;
      yield* f.handle.abort({ by: "user" });
      yield* f.settled("active", "aborted");
      const human = humanInput("human");
      const ids = yield* Effect.all([f.handle.submit(human), f.handle.submit(human)], {
        concurrency: 2,
      });
      assert.deepEqual(ids, ["human", "human"]);
      assert.ok(Option.isNone(yield* f.pollDelivery()));
      assert.deepEqual((yield* f.reopened())?.inputs, [input("held"), human]);
      yield* Deferred.succeed(cleanup, undefined);
      yield* f.cleanupSettled;
      assert.match(yield* f.nextDelivery(), /passive-result/);
      assert.ok(Option.isNone(yield* f.pollDelivery()));
      assert.deepEqual((yield* f.handle.pendingMessages()).items, before);
      yield* f.finish();
      yield* f.settled("human", "complete");
      assert.deepEqual((yield* f.reopened())?.inputs, [input("held")]);
      yield* f.handle.clearQueue();
      yield* f.settled("held", "aborted");
    }).pipe(Effect.provide(platform)),
  );

  it.effect(
    "a fresh runtime restores stopped drafts without waking, then admits human reminders",
    () =>
      Effect.gen(function* () {
        const original = yield* fixture();
        yield* original.submit(input("active"));
        const held = { ...humanInput("held"), delivery: "follow-up" as const };
        yield* original.submit(held, (content) => assert.match(content, /passive-result/));
        yield* original.handle.abort({ by: "user" });
        yield* original.settled("active", "aborted");
        yield* original.cleanupSettled;
        const saved = yield* original.reopened();
        assert.ok(saved);
        const fresh = yield* fixture({ stoppedRecord: saved });
        yield* fresh.handle.recover(saved.inputs, true);
        assert.equal(yield* fresh.nextRestoration(), "held");
        assert.ok(Option.isNone(yield* fresh.pollDelivery()));
        assert.equal((yield* fresh.reopened())?.state, "stopped");
        const before = (yield* fresh.handle.pendingMessages()).items;
        assert.equal(before.length, 1);
        assert.match(
          (yield* Effect.flip(fresh.handle.submit(input("control")))).message,
          /needs user input/,
        );
        const human = humanInput("human");
        // Restored drafts keep FIFO: human input resumes the held draft first,
        // then runs itself rather than jumping ahead of the restored queue.
        yield* fresh.submit(human, (content) => assert.match(content, /exact held draft/));
        const pending = (yield* fresh.handle.pendingMessages()).items;
        assert.equal(pending.length, 1);
        assert.match(pending[0]?.text ?? "", /exact human draft/);
        assert.deepEqual((yield* fresh.reopened())?.inputs, [held, human]);
        yield* fresh.finish();
        yield* fresh.settled("held", "complete");
        assert.match(yield* fresh.nextDelivery(), /exact human draft/);
        assert.deepEqual((yield* fresh.reopened())?.inputs, [human]);
        yield* fresh.finish();
        yield* fresh.settled("human", "complete");
        assert.deepEqual((yield* fresh.reopened())?.inputs, []);
        assert.ok(Option.isNone(yield* fresh.pollDelivery()));
        yield* original.handle.clearQueue();
        yield* original.settled("held", "aborted");
      }).pipe(Effect.provide(platform)),
  );

  for (const rejection of ["stale", "unsupported image"] as const) {
    it.effect(`rejected send-now (${rejection}) preserves callbacks and journal cleanup`, () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.submit(input("active"));
        yield* f.submit({
          ...input("queued"),
          attachments:
            rejection === "stale"
              ? []
              : [{ kind: "image", name: "image.png", mimeType: "image/png", data: "AAA=" }],
        });
        const id = rejection === "stale" ? "missing-part" : yield* f.partId("queued");
        f.settings.setBlockImages(true);
        const failure = yield* Effect.flip(f.handle.sendQueuedMessageNow(id));
        assert.match(
          failure.message,
          rejection === "stale" ? /no longer available/ : /cannot accept images/,
        );
        assert.equal(f.aborts(), 0);
        assert.deepEqual(yield* f.handle.currentTurnIds(), ["active", "queued"]);
        yield* f.finish();
        yield* f.settled("active", "complete");
        yield* f.handle.clearQueue();
        yield* f.settled("queued", "aborted");
        const record = yield* f.reopened();
        assert.equal(record?.state, "complete");
        assert.deepEqual(record.inputs, []);
        assert.deepEqual(
          f.outcomes.map(({ turnId, outcome }) => [turnId, outcome]),
          [
            ["active", "complete"],
            ["queued", "aborted"],
          ],
        );
      }).pipe(Effect.provide(platform)),
    );
  }

  it.effect("valid send-now transfers once without pausing remaining recovery", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.submit(input("active"));
      yield* f.submit(input("selected"));
      yield* f.submit(input("held"));
      const sending = yield* f.handle
        .sendQueuedMessageNow(yield* f.partId("selected"))
        .pipe(Effect.forkChild);
      assert.equal(yield* f.nextDelivery(), "selected");
      yield* f.settled("active", "aborted");
      const record = yield* f.reopened();
      assert.equal(record?.state, "active");
      assert.deepEqual(
        record.inputs.map((item) => item.turnId),
        ["selected", "held"],
      );
      yield* f.finish();
      yield* Fiber.join(sending);
      yield* f.settled("selected", "complete");
      yield* f.handle.clearQueue();
      yield* f.settled("held", "aborted");
      assert.equal(f.aborts(), 1);
      assert.deepEqual(
        f.outcomes.map(({ turnId, outcome }) => [turnId, outcome]),
        [
          ["active", "aborted"],
          ["selected", "complete"],
          ["held", "aborted"],
        ],
      );
      assert.deepEqual((yield* f.reopened())?.inputs, []);
      assert.equal((yield* f.reopened())?.state, "complete");
    }).pipe(Effect.provide(platform)),
  );

  it.effect("send-now failure after abort still settles and cleans the interrupted input", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.submit(input("active"));
      yield* f.submit(input("selected"));
      f.failNextRun();
      const failure = yield* Effect.flip(
        f.handle.sendQueuedMessageNow(yield* f.partId("selected")),
      );
      assert.match(failure.message, /preparation failed/);
      yield* f.settled("active", "aborted");
      assert.deepEqual(
        f.outcomes.map(({ turnId, outcome }) => [turnId, outcome]),
        [["active", "aborted"]],
      );
      const record = yield* f.reopened();
      assert.equal(record?.state, "active");
      assert.deepEqual(
        record.inputs.map((item) => item.turnId),
        ["selected"],
      );
      // Finish the still-owned selected correlation at fixture teardown.
    }).pipe(Effect.provide(platform)),
  );
});
