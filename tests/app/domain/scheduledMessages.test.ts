import { it } from "@effect/vitest";
import { prepareOwnership } from "../../../src/domain/project-sessions/handoffOwnership";
import {
  SessionBindingStorage,
  makeSessionBindingStorageLive,
} from "../../../src/services/storage/SessionBindingStorage";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Clock, Deferred, Effect, Fiber, FileSystem, Layer, Queue, Stream } from "effect";
import { makeScheduledMessageStorageLive } from "../../../src/services/storage/ScheduledMessageStorage";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, describe, expect, vi } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as cakeChatTargets from "../../../src/domain/cake-chats/cakeChatTargets";
import * as discussionSessions from "../../../src/domain/discussion-sessions/discussionSessions";
import * as projectSessionOperations from "../../../src/domain/project-sessions/projectSessionOperations";
import * as projectSessionMetadata from "../../../src/domain/project-sessions/projectSessionMetadata";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import type { RuntimeRecoveryInput } from "../../../src/services/storage/RuntimeRecoveryStorage";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import {
  encodeScheduledMessage,
  parseScheduledMessage,
  scheduledMessageOrigin,
} from "../../../src/contracts/conversations/scheduled-message-envelope";
import * as scheduledMessages from "../../../src/domain/scheduled-messages/scheduledMessages";
import type {
  ScheduledMessage,
  ScheduledMessageError,
  ScheduledMessageUpdate,
} from "../../../src/contracts/scheduled-messages/scheduled-message-data";
import type { ScheduledInputReceipt } from "../../../src/contracts/scheduled-messages/scheduled-input-receipt";
import type { PiPendingMessages } from "../../../src/contracts/conversations/pending-message-data";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { ScheduledMessageStorage } from "../../../src/services/storage/ScheduledMessageStorage";
import { TriggerTestLive } from "../helpers/triggerTestLayer";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";

// SAFETY: this fixture replaces all target dependencies, leaving only its state services.
const cancel = (id: string) =>
  scheduledMessages.cancel(id) as Effect.Effect<
    void,
    ScheduledMessageError,
    ScheduledMessages | ApplicationState
  >;
const iso = (seconds: number) => new Date(seconds * 1_000).toISOString();
const message = {
  id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
  targetSessionId: CAKE_CHAT_SESSION_ID,
  text: "Check the build",
  sendAt: iso(5),
  createdAt: iso(0),
  repeatEverySeconds: 120,
} satisfies ScheduledMessage;

afterEach(() => vi.restoreAllMocks());

const fixture = Effect.fn("ScheduledMessagesTest.fixture")(function* (
  initial: readonly ScheduledMessage[] = [message],
) {
  const clock = yield* Clock.Clock;
  let disk: readonly ScheduledMessage[] = initial;
  let failAdmission = false;
  let failPublication = false;
  let existingAvailable = true;
  const openedTargets: string[] = [];
  const admitted: RuntimeRecoveryInput[] = [];
  const receipts = new Map<string, ScheduledInputReceipt>();
  const queue: PiPendingMessages["items"][number][] = [];
  const removed: string[] = [];
  const protectedSessions = new Set<string>();
  const promoted: string[] = [];
  const target: {
    streaming: boolean;
    integration?: string;
    integrationCapabilities: { receipts: boolean; steer: boolean };
  } = {
    streaming: false,
    integrationCapabilities: { receipts: true, steer: true },
  };
  const handle = {
    profile: "ProjectSession",
    snapshot: () => Effect.succeed(target),
    currentTurnIds: () => Effect.succeed([]),
    pendingMessages: () => Effect.sync(() => ({ items: [...queue] })),
    scheduledInputReceipt: (id: string) => Effect.sync(() => receipts.get(id)),
    submit: (input: RuntimeRecoveryInput) =>
      Effect.gen(function* () {
        if (failAdmission) {
          failAdmission = false;
          return yield* new SessionRuntimeError({
            operation: "delivery",
            message: "Admission unavailable",
          });
        }
        if (!receipts.has(input.turnId)) {
          admitted.push(input);
          receipts.set(input.turnId, { status: "pending" });
          queue.push({
            itemId: input.turnId,
            turnId: input.turnId,
            partId: `queued-${input.turnId}`,
            text: input.text,
            lane: "steering",
            position: queue.length + 1,
            state: "queued",
          });
        }
        return input.turnId;
      }),
    removeQueuedMessage: (partId: string) =>
      Effect.sync(() => {
        const index = queue.findIndex((item) => (item.partId ?? item.itemId) === partId);
        if (index >= 0) {
          const [item] = queue.splice(index, 1);
          if (item) receipts.set(item.turnId ?? item.itemId, { status: "canceled" });
          removed.push(partId);
        }
        return { steering: [], followUp: [] };
      }),
    steerQueuedMessage: (partId: string) =>
      Effect.sync(() => {
        const index = queue.findIndex((item) => item.partId === partId);
        const item = queue[index];
        if (item) queue[index] = { ...item, lane: "steering" };
        promoted.push(partId);
        return { steering: [], followUp: [] };
      }),
    publishSessionChanged: () =>
      Effect.suspend(() =>
        failPublication
          ? ((failPublication = false),
            Effect.fail(
              new SessionRuntimeError({
                operation: "publish",
                message: "Publication failed after admission",
              }),
            ))
          : Effect.void,
      ),
  } as unknown as CakeSessionHandle;
  // The scoped acquisition boundary is replaced, never any live runtime or queue.
  vi.spyOn(cakeChatTargets, "acquireAvailable").mockImplementation((sessionId) => {
    openedTargets.push(sessionId);
    return Effect.succeed(handle) as never;
  });
  vi.spyOn(projectSessionOperations, "prepareAgentCommand").mockImplementation(({ sessionId }) => {
    openedTargets.push(sessionId);
    return Effect.succeed(handle) as never;
  });
  vi.spyOn(projectSessionMetadata, "inspect").mockImplementation(() => Effect.succeed({}) as never);
  const app = {
    ...defaultApplicationState(),
    projects: [{ path: "/project", name: "Project", addedAt: iso(0), lastOpenedAt: iso(0) }],
  };
  const layer = ScheduledMessages.layer.pipe(
    Layer.provide(
      Layer.succeed(ScheduledMessageStorage, {
        load: () => Effect.sync(() => disk),
        save: (messages) =>
          Effect.sync(() => {
            disk = [...messages];
          }),
      }),
    ),
  );
  const application = fakeApplicationState({ snapshot: () => app });
  const existing = fakeCakeSessionRuntimes({
    acquireSession: () =>
      Effect.suspend(() =>
        existingAvailable
          ? Effect.succeed(handle)
          : Effect.fail(
              new SessionRuntimeError({
                operation: "acquireSession",
                message: "Session has not been assembled",
              }),
            ),
      ),
  });
  // SAFETY: all target acquisitions and metadata inspections are mocked above.
  const worker = scheduledMessages.runWorker as Effect.Effect<
    never,
    never,
    ScheduledMessages | ApplicationState
  >;
  const start = Effect.fn("ScheduledMessagesTest.start")(function* () {
    yield* scheduledMessages.initialize();
    return yield* worker.pipe(Effect.forkScoped);
  });
  const consume = (id: string) => {
    receipts.set(id, { status: "consumed", consumedAt: clock.currentTimeMillisUnsafe() });
    const index = queue.findIndex((item) => (item.turnId ?? item.itemId) === id);
    if (index >= 0) queue.splice(index, 1);
  };
  return {
    layer: Layer.mergeAll(
      TriggerTestLive,
      layer,
      application,
      existing,
      fakeTaskInputStorage({
        isRecipient: (id) => Effect.sync(() => protectedSessions.has(id)),
        protectRecipient: (id) => Effect.sync(() => void protectedSessions.add(id)),
      }),
    ),
    protectedSessions,
    openedTargets,
    closeExisting: () => {
      existingAvailable = false;
    },
    start,
    admitted,
    handle,
    target,
    receipts,
    queue,
    removed,
    promoted,
    consume,
    disk: () => disk,
    app,
    failAdmission: () => {
      failAdmission = true;
    },
    failPublication: () => {
      failPublication = true;
    },
  };
});

it.effect(
  "waits behind human work without synthetic steering and preserves the exact scheduled ID",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture([{ ...message, targetSessionId: "external" }]);
      f.target.integration = "scripted";
      f.target.integrationCapabilities.steer = false;
      f.target.streaming = true;
      yield* Effect.gen(function* () {
        const worker = yield* f.start();
        yield* TestClock.adjust("6 seconds");
        const occurrence = f.disk()[0]?.pendingOccurrenceId;
        expect(occurrence).toBeTruthy();
        expect(f.admitted).toHaveLength(0);
        f.target.streaming = false;
        yield* TestClock.adjust("3 seconds");
        expect(f.admitted).toHaveLength(1);
        expect(f.admitted[0]).toMatchObject({ turnId: occurrence, delivery: "prompt" });
        expect(f.promoted).toEqual([]);
        yield* cancel(message.id);
        expect(f.disk()).toEqual([]);
        yield* Fiber.interrupt(worker);
      }).pipe(Effect.provide(f.layer));
    }),
);

it.effect("does not submit or retry blindly when a target cannot acknowledge occurrences", () =>
  Effect.gen(function* () {
    const f = yield* fixture([{ ...message, targetSessionId: "external" }]);
    f.target.integration = "scripted";
    f.target.integrationCapabilities.receipts = false;
    yield* Effect.gen(function* () {
      const worker = yield* f.start();
      yield* TestClock.adjust("7 seconds");
      expect(f.admitted).toEqual([]);
      expect(f.disk()[0]?.deliveryError).toContain("acknowledge");
      yield* Fiber.interrupt(worker);
    }).pipe(Effect.provide(f.layer));
  }),
);

it.effect(
  "serializes schedule writes against handoff and refuses to schedule for retired owners",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const saving = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const sessionId = "prior";
      const workingDirectory = "/project";
      const source = {
        sessionId,
        workingDirectory,
        projectPath: workingDirectory,
        projectName: "Project",
        createdAt: iso(0),
        modifiedAt: iso(0),
        running: false,
        resolved: false,
        unread: false,
        title: "Prior",
        messageCount: 1,
      };
      vi.spyOn(projectSessionMetadata, "inspect").mockImplementation(
        () => Effect.succeed({}) as never,
      );
      // SAFETY: the time-only schedule has no model or condition, and inspect above replaces project lookup.
      const schedule = scheduledMessages.schedule(
        {
          targetSessionId: sessionId,
          sendAt: iso(60),
          text: "Check this",
        },
        "user",
      ) as Effect.Effect<
        ScheduledMessage,
        ScheduledMessageError,
        ScheduledMessages | SessionBindingStorage
      >;
      const layer = ScheduledMessages.layer.pipe(
        Layer.provide(
          Layer.succeed(ScheduledMessageStorage, {
            load: () => Effect.succeed([]),
            save: () =>
              Deferred.succeed(saving, undefined).pipe(Effect.andThen(Deferred.await(resume))),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const bindings = yield* SessionBindingStorage;
        const messages = yield* ScheduledMessages;
        const handoff = bindings.withAdmission(
          sessionId,
          "handoff",
          prepareOwnership(source, "next"),
        );
        const writing = yield* schedule.pipe(Effect.forkChild);
        yield* Deferred.await(saving);
        expect((yield* Effect.flip(handoff)).message).toContain("busy");
        yield* Deferred.succeed(resume, undefined);
        const saved = yield* Fiber.join(writing);
        expect((yield* Effect.flip(handoff)).message).toContain("scheduled messages");
        expect(messages.snapshot().messages).toEqual([saved]);
        yield* messages.transact(() => Effect.succeed([]));
        yield* handoff;
        const blocked = yield* bindings.withAdmission(sessionId, "handoff", Effect.flip(schedule));
        expect(blocked.message).toContain("busy");
        yield* bindings.bindUnique({
          sessionId: "next",
          handoffFrom: sessionId,
          nativeRef: "new",
          integration: "scripted",
          sessionDirectory: "/sessions",
          workingDirectory,
          createdAt: 1,
        });
        expect((yield* Effect.flip(schedule)).message).toContain("read-only");
        expect(messages.snapshot().messages).toEqual([]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layer,
            makeSessionBindingStorageLive(root),
            fakeSessionFamilyStorage(),
            fakeManagedWorktrees(),
            fakeTaskInputStorage(),
            fakeApplicationState(),
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);

describe("messages stored before their protection was passed on", () => {
  const { repeatEverySeconds: _, ...once } = message;
  const stored = { ...once, targetSessionId: "recipient" };

  it.effect("protects the target of one that is due, and sends it once", () =>
    Effect.gen(function* () {
      const f = yield* fixture([{ ...stored, createdBySessionId: "sender" }]);
      f.protectedSessions.add("sender");
      yield* Effect.gen(function* () {
        yield* f.start();
        yield* TestClock.adjust("6 seconds");
        expect(f.protectedSessions.has("recipient")).toBe(true);
        const [admitted] = f.admitted;
        if (!admitted) throw new Error("Expected one admission");
        f.consume(admitted.turnId);
        yield* TestClock.adjust("5 seconds");
        expect(f.disk()).toEqual([]);
        expect(f.admitted).toHaveLength(1);
      }).pipe(Effect.provide(f.layer));
    }),
  );

  it.effect("protects the target of one that already waits in its queue, without a second", () =>
    Effect.gen(function* () {
      const f = yield* fixture([
        { ...stored, createdBySessionId: "sender", pendingOccurrenceId: "admitted-before" },
      ]);
      f.protectedSessions.add("sender");
      f.receipts.set("admitted-before", { status: "pending" });
      yield* Effect.gen(function* () {
        yield* f.start();
        yield* TestClock.adjust("6 seconds");
        f.consume("admitted-before");
        yield* TestClock.adjust("2 seconds");
        expect(f.protectedSessions.has("recipient")).toBe(true);
        expect(f.disk()).toEqual([]);
        expect(f.admitted).toEqual([]);
      }).pipe(Effect.provide(f.layer));
    }),
  );

  it.effect("sends one without a sender as before", () =>
    Effect.gen(function* () {
      const f = yield* fixture([stored]);
      yield* Effect.gen(function* () {
        yield* f.start();
        yield* TestClock.adjust("6 seconds");
        expect(f.admitted).toHaveLength(1);
        expect(f.protectedSessions.size).toBe(0);
      }).pipe(Effect.provide(f.layer));
    }),
  );
});

describe("ScheduledMessages Side Chat transfer", () => {
  const source = cakeChatSideChatSessionId(7);
  const move = Effect.gen(function* () {
    const messages = yield* ScheduledMessages;
    yield* messages.withDelivery(scheduledMessages.transferOwnership(source, CAKE_CHAT_SESSION_ID));
  });

  it.effect(
    "checks old receipt scope after reload, preserves cadence, and retries only unadmitted work",
    () =>
      Effect.gen(function* () {
        const recurring = { ...message, targetSessionId: source, pendingOccurrenceId: "consumed" };
        const waiting = {
          ...recurring,
          id: "b4e2a064-09ab-428b-a479-33546d017746",
          pendingOccurrenceId: "not-admitted",
        };
        const completed = {
          ...recurring,
          id: "c47760a4-ad81-49e0-bb14-a7d6c021d180",
          pendingOccurrenceId: "one-shot",
        };
        const { repeatEverySeconds: _, ...oneShot } = completed;
        const failed = {
          ...recurring,
          id: "a11cfb4d-166c-4dc0-a1ea-a0cf2af46830",
          pendingOccurrenceId: "failed",
        };
        const f = yield* fixture([recurring, waiting, oneShot, failed]);
        const oldSubmit = vi.fn(f.handle.submit);
        const oldReceipt: NonNullable<CakeSessionHandle["scheduledInputReceipt"]> = (id) =>
          Effect.succeed(
            id === "not-admitted"
              ? undefined
              : id === "failed"
                ? { status: "failed", message: "Pi could not answer" }
                : { status: "consumed", consumedAt: 1_000 },
          );
        vi.spyOn(discussionSessions, "acquireBySessionId").mockReturnValue(
          Effect.succeed({ ...f.handle, submit: oldSubmit, scheduledInputReceipt: oldReceipt }),
        );
        yield* Effect.gen(function* () {
          yield* scheduledMessages.initialize();
          yield* move;
        }).pipe(Effect.provide(f.layer));
        yield* Effect.gen(function* () {
          yield* f.start();
          yield* TestClock.adjust("1 second");
          expect(oldSubmit).not.toHaveBeenCalled();
          expect(f.admitted.map((input) => input.turnId)).toEqual(["not-admitted"]);
          expect(f.disk()).toEqual([
            { ...waiting, targetSessionId: CAKE_CHAT_SESSION_ID },
            {
              ...failed,
              targetSessionId: CAKE_CHAT_SESSION_ID,
              pendingOccurrenceSessionId: source,
              deliveryError: "Pi could not answer",
            },
            { ...message, sendAt: iso(121) },
          ]);
          yield* TestClock.adjust("120 seconds");
          expect(f.admitted).toHaveLength(2);
          expect(f.admitted[1]?.turnId).not.toBe("consumed");
          expect(oldSubmit).not.toHaveBeenCalled();
        }).pipe(Effect.provide(f.layer), Effect.scoped);
      }),
  );

  it.effect("discards a due dispatch that acquired the old target across a transfer", () =>
    Effect.gen(function* () {
      const f = yield* fixture([{ ...message, targetSessionId: source, sendAt: iso(0) }]);
      const acquiring = yield* Deferred.make<void>();
      const acquired = yield* Deferred.make<void>();
      const oldSubmit = vi.fn(f.handle.submit);
      vi.spyOn(discussionSessions, "acquireBySessionId").mockReturnValue(
        Deferred.succeed(acquiring, undefined).pipe(
          Effect.andThen(Deferred.await(acquired)),
          Effect.as({ ...f.handle, submit: oldSubmit }),
        ),
      );
      yield* Effect.gen(function* () {
        yield* f.start();
        yield* Deferred.await(acquiring);
        yield* move;
        yield* Deferred.succeed(acquired, undefined);
        yield* TestClock.adjust("2 seconds");
        expect(oldSubmit).not.toHaveBeenCalled();
        expect(f.openedTargets.length).toBeGreaterThan(0);
        expect(f.openedTargets.every((id) => id === CAKE_CHAT_SESSION_ID)).toBe(true);
        expect(f.admitted).toHaveLength(1);
        expect(f.disk()[0]).toMatchObject({ targetSessionId: CAKE_CHAT_SESSION_ID });
      }).pipe(Effect.provide(f.layer), Effect.scoped);
    }),
  );
});

describe("ScheduledMessages delivery-relative recurrence", () => {
  it.effect(
    "persists pending occurrence identity, cancellation and failure metadata through real storage reload",
    () =>
      Effect.gen(function* () {
        const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
          prefix: "scheduled-delivery-",
        });
        const pending = {
          ...message,
          pendingOccurrenceId: "occurrence",
          pendingOccurrenceSessionId: cakeChatSideChatSessionId(7),
          cancelRequested: true,
          deliveryError: "Target unavailable",
        };
        const storageLayer = makeScheduledMessageStorageLive(directory);
        yield* Effect.gen(function* () {
          const storage = yield* ScheduledMessageStorage;
          yield* storage.save([pending]);
          expect(yield* storage.load()).toEqual([pending]);
        }).pipe(Effect.provide(storageLayer));
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
  );

  it.effect(
    "repeatUntil ends recurrence based on actual delivery, and a withdrawn input never retries",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture([{ ...message, repeatUntil: iso(130) }]);
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("60 seconds");
          f.consume(f.admitted[0]!.turnId);
          yield* TestClock.adjust("1 second");
          expect(f.disk()).toEqual([]); // 60 + 120 is past repeatUntil.
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
        const canceled = yield* fixture();
        yield* Effect.gen(function* () {
          const running = yield* canceled.start();
          yield* TestClock.adjust("1 second");
          canceled.receipts.set(canceled.admitted[0]!.turnId, { status: "canceled" });
          canceled.queue.splice(0);
          yield* TestClock.adjust("1 second");
          expect(canceled.disk()).toEqual([]);
          expect(canceled.admitted).toHaveLength(1);
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(canceled.layer));
      }),
  );
  for (const targetSessionId of [
    CAKE_CHAT_SESSION_ID,
    projectChatSessionId("/project"),
    "session-1",
  ]) {
    it.effect(
      `uses steering and exactly one pending occurrence across a blocked hour: ${targetSessionId}`,
      () =>
        Effect.gen(function* () {
          const f = yield* fixture([{ ...message, targetSessionId }]);
          yield* Effect.gen(function* () {
            const running = yield* f.start();
            yield* TestClock.adjust("5 seconds");
            expect(f.admitted).toHaveLength(1);
            const input = f.admitted[0]!;
            expect(input.delivery).toBe("steer");
            expect(parseScheduledMessage(input.text)).toEqual({
              text: message.text,
              origin: scheduledMessageOrigin(message),
            });
            yield* TestClock.adjust("60 minutes");
            expect(f.admitted).toHaveLength(1);
            expect(f.queue).toHaveLength(1);
            expect(f.disk()[0]).toMatchObject({
              sendAt: iso(5),
              pendingOccurrenceId: input.turnId,
            });
            f.consume(input.turnId); // Agent consumed at 3605, not at queue admission or reply completion.
            yield* TestClock.adjust("1 second");
            expect(f.disk()[0]).toMatchObject({ sendAt: iso(3725) });
            expect(f.disk()[0]?.pendingOccurrenceId).toBeUndefined();
            yield* TestClock.adjust("118 seconds");
            expect(f.admitted).toHaveLength(1);
            yield* TestClock.adjust("1 second");
            expect(f.admitted).toHaveLength(2);
            expect(f.admitted[1]?.turnId).not.toBe(input.turnId);
            yield* Fiber.interrupt(running);
          }).pipe(Effect.provide(f.layer));
        }),
    );
  }

  it.effect(
    "idle one-shot remains visible until consumed, then disappears without waiting for a reply",
    () =>
      Effect.gen(function* () {
        const { repeatEverySeconds: _, ...oneShot } = message;
        const f = yield* fixture([oneShot]);
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("5 seconds");
          expect(f.disk()).toHaveLength(1);
          f.consume(f.admitted[0]!.turnId);
          yield* TestClock.adjust("1 second");
          expect(f.disk()).toEqual([]);
          yield* TestClock.adjust("10 minutes");
          expect(f.admitted).toHaveLength(1);
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "restarts before and after consumption preserve identity and the original acknowledgement time",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        let id = "";
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("5 seconds");
          id = f.admitted[0]!.turnId;
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("30 minutes");
          expect(f.admitted).toHaveLength(1);
          expect(f.disk()[0]?.pendingOccurrenceId).toBe(id);
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
        f.consume(id); // Pi consumed at 1805, scheduler was not running to observe it.
        yield* TestClock.adjust("50 seconds");
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("1 second");
          expect(f.disk()[0]?.sendAt).toBe(iso(1925));
          expect(f.admitted).toHaveLength(1);
          // Duplicate observation must not slide the next due time.
          yield* TestClock.adjust("10 seconds");
          expect(f.disk()[0]?.sendAt).toBe(iso(1925));
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "retries failed admission and an ambiguous post-admission failure without duplicate injections",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        f.failAdmission();
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("5 seconds");
          expect(f.admitted).toHaveLength(0);
          const id = f.disk()[0]?.pendingOccurrenceId;
          expect(f.disk()[0]?.deliveryError).toContain("Admission unavailable");
          f.failPublication();
          yield* TestClock.adjust("1 second");
          expect(f.admitted).toHaveLength(1);
          expect(f.admitted[0]?.turnId).toBe(id);
          yield* TestClock.adjust("10 minutes");
          expect(f.admitted).toHaveLength(1);
          expect(f.disk()[0]?.deliveryError).toBeUndefined();
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "cancelling removes only its own pending input; separate schedules and human follow-ups survive",
    () =>
      Effect.gen(function* () {
        const other = {
          ...message,
          id: "b4e2a064-09ab-428b-a479-33546d017746",
          text: "Independent",
        };
        const f = yield* fixture([message, other]);
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("5 seconds");
          f.queue.push({
            itemId: "human",
            partId: "human",
            lane: "follow-up",
            position: 1,
            state: "queued",
            text: "Human follow-up",
          });
          yield* cancel(message.id);
          expect(f.disk().map((item) => item.id)).toEqual([other.id]);
          expect(f.queue.map((item) => item.text)).toContain("Human follow-up");
          expect(f.queue).toHaveLength(2);
          yield* TestClock.adjust("10 minutes");
          expect(f.admitted).toHaveLength(2);
          expect(f.removed).toHaveLength(1);
          expect(f.promoted).toEqual([]);
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "coalesces legacy scheduled follow-ups and adopts the oldest exact input identity",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture([{ ...message, sendAt: iso(500) }]);
        for (const [index, sendAt] of [iso(5), iso(125), iso(245)].entries()) {
          const id = `legacy-${index}`;
          f.receipts.set(id, { status: "pending" });
          f.queue.push({
            itemId: id,
            turnId: id,
            partId: id,
            text: encodeScheduledMessage(
              message.text,
              scheduledMessageOrigin({ ...message, sendAt }),
            ),
            lane: "follow-up",
            position: index + 1,
            state: "queued",
          });
        }
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("1 second");
          expect(f.admitted).toEqual([]);
          expect(f.queue).toHaveLength(1);
          expect(f.queue[0]).toMatchObject({ itemId: "legacy-0", lane: "steering" });
          expect(f.disk()[0]).toMatchObject({ sendAt: iso(5), pendingOccurrenceId: "legacy-0" });
          f.consume("legacy-0");
          yield* TestClock.adjust("1 second");
          expect(f.disk()[0]?.sendAt).toBe(iso(121));
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "future schedules never assemble or restore a target just to look for legacy queues",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture([{ ...message, targetSessionId: "session-1", sendAt: iso(500) }]);
        f.closeExisting();
        yield* Effect.gen(function* () {
          const running = yield* f.start();
          yield* TestClock.adjust("10 seconds");
          expect(f.openedTargets).toEqual([]);
          expect(f.disk()).toEqual([
            { ...message, targetSessionId: "session-1", sendAt: iso(500) },
          ]);
          yield* TestClock.adjust("490 seconds");
          expect(f.openedTargets).toContain("session-1");
          expect(f.admitted).toHaveLength(1);
          yield* Fiber.interrupt(running);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect("removed projects fail honestly and never retarget or admit the occurrence", () =>
    Effect.gen(function* () {
      const f = yield* fixture([{ ...message, targetSessionId: projectChatSessionId("/removed") }]);
      yield* Effect.gen(function* () {
        const running = yield* f.start();
        yield* TestClock.adjust("10 seconds");
        expect(f.admitted).toEqual([]);
        expect(f.disk()[0]?.deliveryError).toContain("no registered project");
        yield* Fiber.interrupt(running);
      }).pipe(Effect.provide(f.layer));
    }),
  );

  it.effect(
    "destination-scoped projections retain pending state and consumption-relative updates",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* Effect.gen(function* () {
          yield* scheduledMessages.initialize();
          const updates = yield* Queue.unbounded<ScheduledMessageUpdate>();
          yield* (yield* scheduledMessages.observe(CAKE_CHAT_SESSION_ID)).pipe(
            Stream.runForEach((update) => Queue.offer(updates, update)),
            Effect.forkScoped,
          );
          expect(yield* Queue.take(updates)).toMatchObject({
            _tag: "Snapshot",
            messages: [message],
          });
          yield* cancel(message.id);
          expect(yield* Queue.take(updates)).toMatchObject({
            _tag: "Event",
            event: { _tag: "Upserted", message: { cancelRequested: true } },
          });
          expect(yield* Queue.take(updates)).toMatchObject({
            _tag: "Event",
            event: { _tag: "Removed", id: message.id },
          });
        }).pipe(Effect.provide(f.layer));
      }),
  );
});
