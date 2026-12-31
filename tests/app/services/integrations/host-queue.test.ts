import { milestones } from "../../../helpers/milestones";
import { it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { expect, vi } from "vitest";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import type {
  CakeIntegration,
  FramedIntegrationInput,
  IntegrationEvent,
  IntegrationInput,
  IntegrationMessage,
  IntegrationSession,
} from "../../../../src/integration-sdk";
import { RuntimeRecoveryStorage } from "../../../../src/services/storage/RuntimeRecoveryStorage";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

const configuration = {
  integration: "custom.hosted",
  provider: "custom",
  modelId: "mini",
  thinkingLevel: "off",
  fastMode: false,
} as const;

const openSession = openIntegrationSession({ configuration });

interface ControlledTurn {
  readonly input: IntegrationInput;
  readonly framed?: FramedIntegrationInput;
  readonly finish: (answer?: string) => void;
  readonly fail: (reason: string) => void;
}

/**
 * Minimal custom integration that declares `capabilities.queue` (plus `steer` and `recover`)
 * without implementing `session.queue`. Cake's integration host provides the full queue UX.
 */
function makeMinimalCustomIntegration({ namesTurns = true, steer = true } = {}) {
  const messages: IntegrationMessage[] = [];
  const consumed = new Set<string>();
  const active = new Map<string, ControlledTurn>();
  const submitted: IntegrationInput[] = [];
  const framedInputs: FramedIntegrationInput[] = [];
  let failNextSubmit: string | undefined;
  let emitCurrent: ((event: IntegrationEvent) => void) | undefined;

  const snapshot = () => ({
    messages: [...messages],
    streaming: active.size > 0,
    ...(namesTurns ? { activeTurnIds: [...active.keys()] } : null),
  });

  const changes = milestones();
  const publish = () => {
    changes.changed();
    emitCurrent?.({ type: "snapshot", snapshot: snapshot() });
  };

  const integration: CakeIntegration = {
    id: "custom.hosted",
    name: "Minimal Custom",
    capabilities: { queue: true, steer, recover: true, attachments: true },
    models: {
      async catalog() {
        return {
          providers: [{ id: "custom", name: "Custom", authenticated: true }],
          models: [{ provider: "custom", id: "mini", name: "Mini", input: ["text", "image"] }],
        };
      },
    },
    async open(request): Promise<IntegrationSession> {
      emitCurrent = request.emit;
      return {
        async snapshot() {
          return snapshot();
        },
        async submit(input) {
          if (failNextSubmit) {
            const reason = failNextSubmit;
            failNextSubmit = undefined;
            throw new Error(reason);
          }
          const framed = request.host.input?.frame(input, { notes: ["Turn note"] });
          submitted.push(input);
          consumed.add(input.turnId);
          if (framed) framedInputs.push(framed);
          messages.push({
            id: `u:${input.turnId}`,
            role: "user",
            text: input.displayText ?? input.text,
            turnId: input.turnId,
          });
          active.set(input.turnId, {
            input,
            ...(framed ? { framed } : null),
            finish(answer = `Reply: ${input.displayText ?? input.text}`) {
              if (!active.delete(input.turnId)) return;
              messages.push({
                id: `a:${input.turnId}`,
                role: "assistant",
                text: answer,
                turnId: input.turnId,
              });
              publish();
              // The turn can have begun before Cake restarted.
              emitCurrent?.({
                type: "settled",
                turnId: input.turnId,
                outcome: "complete",
                result: answer,
              });
            },
            fail(reason: string) {
              if (!active.delete(input.turnId)) return;
              publish();
              // The turn can have begun before Cake restarted.
              emitCurrent?.({
                type: "settled",
                turnId: input.turnId,
                outcome: "failed",
                message: reason,
              });
            },
          });
          publish();
        },
        async stop() {
          const stoppedIds = [...active.keys()];
          active.clear();
          publish();
          for (const turnId of stoppedIds) {
            request.emit({ type: "settled", turnId, outcome: "aborted" });
          }
        },
        async receipt(turnId) {
          return consumed.has(turnId) ? "consumed" : undefined;
        },
        async close() {
          emitCurrent = undefined;
        },
      };
    },
  };

  return {
    integration,
    changes,
    submitted,
    framedInputs,
    active,
    messages,
    consumed,
    setFailNextSubmit(reason: string | undefined) {
      failNextSubmit = reason;
    },
  };
}

it.live(
  "gives queue-less integrations declaring capabilities.queue full queue edit, move, remove, pause, sendNow, steer, and host.input framing",
  () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const harness = makeMinimalCustomIntegration();

      yield* inBackend(
        Effect.gen(function* () {
          const { handle } = yield* openSession;
          const initial = yield* handle.snapshot();
          expect(initial.integrationCapabilities).toMatchObject({
            queue: true,
            steer: true,
            queueEdit: true,
            queueMove: true,
            queuePause: true,
            queueSteer: true,
            queueSendNow: true,
          });

          const settled: { turnId: string; outcome: string; message?: string }[] = [];
          yield* handle.lifecycle.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event._tag === "TurnSettled") {
                  harness.changes.changed();
                  settled.push({
                    turnId: event.turnId,
                    outcome: event.outcome,
                    ...(event.message ? { message: event.message } : null),
                  });
                }
              }),
            ),
            Effect.forkScoped,
          );

          // Turn 1 starts immediately and stays active.
          const t1 = yield* handle.prompt("First turn", [
            { kind: "file", name: "note.txt", path: "/workspace/note.txt" },
          ]);
          expect(harness.active.has(t1)).toBe(true);
          expect(harness.framedInputs[0]?.contextBlock).toContain("<cake_context>");
          expect(harness.framedInputs[0]?.contextBlock).toContain("Turn note");
          expect(harness.framedInputs[0]?.contextBlock).toContain("/workspace/note.txt");
          expect(harness.framedInputs[0]?.userText).toBe("First turn");

          // Queue 3 follow-ups while busy.
          const t2 = yield* handle.followUp("Second");
          const t3 = yield* handle.followUp("Third");
          const t4 = yield* handle.followUp("Fourth");

          // Edit t2, reorder t3 before t2, and remove t4.
          yield* handle.updateQueuedMessage(t2, "Second edited");
          yield* handle.reorderPendingMessage({ itemId: t3, position: 1 });
          yield* handle.removeQueuedMessage(t4);

          const queued = yield* handle.listQueuedMessages();
          expect(queued.followUp).toEqual(["Third", "Second edited"]);
          expect(yield* handle.inputReceipt!(t4)).toBe("canceled");
          expect(yield* handle.inputReceipt!(t3)).toBe("pending");
          expect(yield* handle.inputReceipt!(t1)).toBe("consumed");
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) => list.some((s) => s.turnId === t4 && s.outcome === "aborted"),
          );

          // Steer promotes t3 mid-turn with delivery "steer".
          yield* handle.steerQueuedMessage(t3);
          expect(harness.active.has(t3)).toBe(true);
          expect(harness.submitted.find((item) => item.turnId === t3)?.delivery).toBe("steer");
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Second edited"]);

          // Pause queue before finishing active turns: t2 must stay queued.
          yield* handle.setQueuePaused(true);
          expect((yield* handle.snapshot()).queuePaused).toBe(true);
          harness.active.get(t1)?.finish("Done 1");
          harness.active.get(t3)?.finish("Done 3");
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) =>
              list.some((s) => s.turnId === t1 && s.outcome === "complete") &&
              list.some((s) => s.turnId === t3 && s.outcome === "complete"),
          );
          expect(harness.active.size).toBe(0);
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Second edited"]);

          // Direct prompt overtakes a paused queue without unpausing it.
          const t5 = yield* handle.prompt("Urgent direct");
          expect(harness.active.has(t5)).toBe(true);
          expect((yield* handle.snapshot()).queuePaused).toBe(true);
          harness.active.get(t5)?.finish("Done 5");
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) => list.some((s) => s.turnId === t5 && s.outcome === "complete"),
          );
          expect(harness.active.size).toBe(0);
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Second edited"]);

          // Resume queue drains t2 automatically.
          yield* handle.setQueuePaused(false);
          yield* harness.changes.until(
            Effect.sync(() => harness.active.has(t2)),
            Boolean,
          );
          expect(harness.submitted.find((item) => item.turnId === t2)?.text).toBe("Second edited");

          // Queue t6 while t2 is running, then sendQueuedMessageNow interrupts t2 and runs t6 immediately.
          const t6 = yield* handle.followUp("Jump ahead");
          yield* handle.sendQueuedMessageNow(t6);
          yield* harness.changes.until(
            Effect.sync(() => harness.active.has(t6)),
            Boolean,
          );
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) => list.some((s) => s.turnId === t2 && s.outcome === "aborted"),
          );
          harness.active.get(t6)?.finish("Done 6");
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) => list.some((s) => s.turnId === t6 && s.outcome === "complete"),
          );
        }),
        root,
        harness.integration,
      );
    }),
);

it.live("sends what the user writes past a paused queue first, if the agent can't be steered", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const harness = makeMinimalCustomIntegration({ steer: false });
    yield* inBackend(
      Effect.gen(function* () {
        const { handle } = yield* openSession;
        const runs = (turnId: string) =>
          harness.changes.until(
            Effect.sync(() => harness.active.has(turnId)),
            Boolean,
          );
        const first = yield* handle.prompt("Working");
        yield* handle.followUp("Waits");
        yield* handle.followUp("Waits too");
        yield* handle.setQueuePaused(true);
        const direct = crypto.randomUUID();
        yield* handle.submit({
          turnId: direct,
          text: "Before the others",
          delivery: "prompt",
          attachments: [],
          markdown: false,
          human: true,
          skipPausedQueue: true,
        });
        expect((yield* handle.listQueuedMessages()).followUp).toEqual([
          "Before the others",
          "Waits",
          "Waits too",
        ]);
        harness.active.get(first)?.finish();
        yield* runs(direct);
        harness.active.get(direct)?.finish();
        yield* harness.changes.until(
          Effect.sync(() => harness.active.size),
          (size) => size === 0,
        );
        expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Waits", "Waits too"]);
        const { queuePaused, stopsAfterStep } = yield* handle.snapshot();
        expect(queuePaused).toBe(true);
        // Cake's queue can't end a run between two steps for an integration.
        expect(stopsAfterStep).toBeUndefined();
        expect(handle.stopAfterStep).toBeUndefined();
      }),
      root,
      harness.integration,
    );
  }),
);

it.live(
  "pauses human queued messages on stop or advance failure while failing cross-session messages immediately",
  () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const harness = makeMinimalCustomIntegration();

      yield* inBackend(
        Effect.gen(function* () {
          const { handle } = yield* openSession;
          const settled: { turnId: string; outcome: string; message?: string }[] = [];
          yield* handle.lifecycle.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event._tag === "TurnSettled") {
                  harness.changes.changed();
                  settled.push({
                    turnId: event.turnId,
                    outcome: event.outcome,
                    ...(event.message ? { message: event.message } : null),
                  });
                }
              }),
            ),
            Effect.forkScoped,
          );

          // Stop while a human message is queued pauses the queue.
          const t1 = yield* handle.prompt("Work");
          const t2 = yield* handle.followUp("Waiting human");
          yield* handle.abort({ by: "user" });
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) => list.some((s) => s.turnId === t1 && s.outcome === "aborted"),
          );
          expect((yield* handle.snapshot()).queuePaused).toBe(true);
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Waiting human"]);

          // Advance failure on human message keeps it queued and paused.
          harness.setFailNextSubmit("Backend offline");
          yield* handle.setQueuePaused(false);
          yield* handle.updates.pipe(
            Stream.filterEffect(() =>
              handle.snapshot().pipe(Effect.map((snap) => snap.queuePaused === true)),
            ),
            Stream.runHead,
          );
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Waiting human"]);
          expect(
            (yield* handle.snapshot()).diagnostics.some((d) => d.includes("Backend offline")),
          ).toBe(true);

          // Clear human queue, then verify a cross-session message fails immediately on advance failure without pausing.
          yield* handle.removeQueuedMessage(t2);
          yield* handle.setQueuePaused(false);
          const t3 = yield* handle.prompt("Busy");
          const crossPayload = encodeCrossSessionMessage("Status ping", {
            version: 1,
            messageId: "20000000-0000-4000-8000-000000000001",
            threadId: "20000000-0000-4000-8000-000000000002",
            sequence: 1,
            expectsResponse: false,
            sender: { sessionId: "sender-1", title: "Coordinator", kind: "cake-chat" },
          });
          const tCross = yield* handle.followUp(crossPayload);
          harness.setFailNextSubmit("Temporary outage");
          harness.active.get(t3)?.finish("Done 3");
          yield* harness.changes.until(
            Effect.sync(() => settled),
            (list) => list.some((s) => s.turnId === tCross && s.outcome === "failed"),
          );
          expect(settled.find((s) => s.turnId === tCross)?.message).toContain(
            "Minimal Custom never read this message",
          );
          expect((yield* handle.snapshot()).queuePaused).toBe(false);
          expect((yield* handle.listQueuedMessages()).followUp).toEqual([]);
        }),
        root,
        harness.integration,
      );
    }),
);

it.live("recovers queued and consumed turns across a Cake restart using the host queue", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const harness = makeMinimalCustomIntegration();
    let t1Id = "";
    let t2Id = "";

    // First backend lifetime: t1 completes right before crash, t2 is still queued.
    yield* inBackend(
      Effect.gen(function* () {
        const { handle } = yield* openSession;
        t1Id = yield* handle.prompt("Before restart");
        t2Id = yield* handle.followUp("Queued across restart");
        // Simulate backend process dying after t1 finished on the agent side but before Cake observed settlement.
        harness.active.delete(t1Id);
        harness.messages.push({
          id: `a:${t1Id}`,
          role: "assistant",
          text: "Completed while restarting",
          turnId: t1Id,
        });
      }),
      root,
      harness.integration,
    );

    // Second backend lifetime: replay journal via host-managed recover().
    yield* inBackend(
      Effect.gen(function* () {
        const record = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
        expect(record?.inputs.map(({ turnId }) => turnId)).toEqual([t1Id, t2Id]);

        const session = yield* openSession;
        const settled: { turnId: string; outcome: string }[] = [];
        yield* session.handle.lifecycle.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event._tag === "TurnSettled") {
                settled.push({ turnId: event.turnId, outcome: event.outcome });
                harness.changes.changed();
              }
            }),
          ),
          // Reconnect can publish the recovered settlement as soon as this fiber
          // yields. Subscribe before handing control back to the event loop.
          Effect.forkScoped({ startImmediately: true }),
        );

        yield* session.replay;
        // t1 was already answered in the native snapshot, so host queue settles it and advances to t2!
        yield* harness.changes.until(
          Effect.sync(() => settled),
          (list) => list.some((s) => s.turnId === t1Id && s.outcome === "complete"),
        );
        yield* harness.changes.until(
          Effect.sync(() => harness.active.has(t2Id)),
          Boolean,
        );
        harness.active.get(t2Id)?.finish("Recovered t2");
        yield* harness.changes.until(
          Effect.sync(() => settled),
          (list) => list.some((s) => s.turnId === t2Id && s.outcome === "complete"),
        );
      }),
      root,
      harness.integration,
    );
  }),
);

it.live.each([
  { reports: "the turn", namesTurns: true, paused: false },
  { reports: "only that it works", namesTurns: false, paused: false },
  { reports: "the turn, past a paused queue", namesTurns: true, paused: true },
])(
  "waits after a Cake restart for an agent that still works on a turn, if it reports $reports",
  ({ namesTurns, paused }) =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const harness = makeMinimalCustomIntegration({ namesTurns });
      const { running, waiting } = yield* inBackend(
        Effect.gen(function* () {
          const { handle } = yield* openSession;
          const running = yield* handle.prompt("Long work");
          const waiting = yield* handle.followUp("Then this");
          if (paused) yield* handle.setQueuePaused(true);
          return { running, waiting };
        }),
        root,
        harness.integration,
      );
      yield* inBackend(
        Effect.gen(function* () {
          const settled: string[] = [];
          const session = yield* openIntegrationSession({
            configuration,
            onTurnSettled: ({ turnId, outcome, result }) =>
              Effect.sync(() => {
                harness.changes.changed();
                settled.push(`${turnId === running ? "running" : "waiting"} ${outcome}`);
                if (outcome === "complete") expect(result?.text).toMatch(/^Reply: /);
              }),
          });
          const { handle, replay } = session;
          yield* replay;
          expect(settled).toEqual([]);
          expect(harness.submitted.map(({ turnId }) => turnId)).toEqual([running]);
          expect(yield* handle.snapshot()).toMatchObject({
            streaming: true,
            queuePaused: paused,
          });
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Then this"]);

          harness.active.get(running)?.finish();
          yield* harness.changes.until(
            Effect.sync(() => settled.length),
            (count) => count === 1,
          );
          expect(settled).toEqual(["running complete"]);
          if (paused) {
            expect(harness.active.size).toBe(0);
            yield* handle.setQueuePaused(false);
          }
          yield* harness.changes.until(
            Effect.sync(() => harness.active.has(waiting)),
            Boolean,
          );
          harness.active.get(waiting)?.finish();
          yield* harness.changes.until(
            Effect.sync(() => settled.length),
            (count) => count === 2,
          );
          expect(settled).toEqual(["running complete", "waiting complete"]);
        }),
        root,
        harness.integration,
      );
    }),
);

it.live("fails a turn that the agent no longer works on after a Cake restart, and goes on", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const harness = makeMinimalCustomIntegration();
    const { ended, waiting } = yield* inBackend(
      Effect.gen(function* () {
        const { handle } = yield* openSession;
        const ended = yield* handle.prompt("Long work");
        return { ended, waiting: yield* handle.followUp("Then this") };
      }),
      root,
      harness.integration,
    );
    harness.active.clear();
    yield* inBackend(
      Effect.gen(function* () {
        const failures = new Map<string, string | undefined>();
        const session = yield* openIntegrationSession({
          configuration,
          onTurnSettled: ({ turnId, outcome, message }) =>
            Effect.sync(() => {
              if (outcome === "failed") failures.set(turnId, message);
              harness.changes.changed();
            }),
        });
        yield* session.replay;
        yield* harness.changes.until(
          Effect.sync(() => harness.active.has(waiting)),
          Boolean,
        );
        yield* harness.changes.until(
          Effect.sync(() => failures.size),
          (count) => count === 1,
        );
        expect(failures.get(ended)).toBe(
          "Cake restarted before Minimal Custom finished this turn.",
        );
      }),
      root,
      harness.integration,
    );
  }),
);

it.live("keeps a turn whose send was canceled when the agent already had the message", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const harness = makeMinimalCustomIntegration();
    const { integration, active } = harness;
    const signals: (AbortSignal | undefined)[] = [];
    yield* inBackend(
      Effect.gen(function* () {
        const { handle } = yield* openSession;
        const sending = yield* handle.prompt("Already out").pipe(Effect.forkChild);
        yield* harness.changes.until(
          Effect.sync(() => active.size),
          (size) => size === 1,
        );
        yield* Fiber.interrupt(sending);
        expect(signals[0]?.aborted).toBe(true);
        const [turnId = ""] = active.keys();
        expect(yield* handle.currentTurnIds()).toEqual([turnId]);
        const ended = yield* handle.lifecycle.pipe(
          Stream.filter((event) => event._tag === "TurnSettled" && event.turnId === turnId),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        active.get(turnId)?.finish("Done");
        yield* Fiber.join(ended);
        // TurnSettled precedes the settlement hooks. The host drops the ID after they finish.
        const run = Effect.runPromiseWith(yield* Effect.context());
        yield* Effect.promise(() =>
          vi.waitFor(async () => expect(await run(handle.currentTurnIds())).toEqual([])),
        );
      }),
      root,
      {
        ...integration,
        async open(request) {
          const session = await integration.open(request);
          return {
            ...session,
            async submit(input, signal) {
              signals.push(signal);
              await session.submit(input);
              await new Promise<void>((resolve) => {
                if (signal?.aborted) resolve();
                else signal?.addEventListener("abort", () => resolve(), { once: true });
              });
            },
          };
        },
      },
    );
  }),
);
