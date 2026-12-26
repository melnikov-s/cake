import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import {
  AGENT_START_TIMEOUT,
  DELIVERY_RUNTIME_TIMEOUT,
} from "../../../src/domain/conversations/deliveryDeadlines";
import { heldAttentionHarness } from "../helpers/heldAttentionHarness";

const clientId = "0f4a7d2e-3b1c-4e5f-8a9b-1c2d3e4f5a6b";
const send = sessionChats
  .deliver(
    {
      sessionId: CAKE_CHAT_SESSION_ID,
      text: "Ship the fix",
      attachments: [],
      renderUserMessageAsMarkdown: false,
      clientId,
    },
    "prompt",
  )
  .pipe(Effect.scoped);

// An agent saves an input and starts its run together, so the deadline alone cannot tell a stuck
// admission from a slow one. The durable receipt decides what the person is told.
describe("a send that passes its delivery deadline", () => {
  it.effect("succeeds when Pi had already saved the input", () => {
    const f = heldAttentionHarness();
    return Effect.gen(function* () {
      f.state.beforeSubmit = Effect.sync(() => f.receipts.set(clientId, "pending")).pipe(
        Effect.andThen(Effect.never),
      );
      const delivery = yield* send.pipe(Effect.forkChild);
      yield* TestClock.adjust(DELIVERY_RUNTIME_TIMEOUT);
      expect(yield* Fiber.join(delivery)).toBe(clientId);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("fails naming the step, session and turn when nothing was saved", () => {
    const f = heldAttentionHarness();
    return Effect.gen(function* () {
      f.state.beforeSubmit = Effect.never;
      const delivery = yield* send.pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(DELIVERY_RUNTIME_TIMEOUT);
      const failure = yield* Fiber.join(delivery);
      expect(failure.message).toContain("Cake could not hand this message to the agent");
      expect(failure.message).toContain("it waited 30 seconds for the agent to accept it");
      expect(failure.message).toContain(`session ${CAKE_CHAT_SESSION_ID}`);
      expect(failure.message).toContain(`turn ${clientId}`);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("goes on while the agent's program starts, and arrives once", () => {
    const f = heldAttentionHarness();
    return Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      f.state.sendStep = { name: "Claude to start", since: 0, startsAgent: true };
      f.state.beforeSubmit = Deferred.await(started);
      const delivery = yield* send.pipe(Effect.forkChild);
      yield* TestClock.adjust("59 seconds");
      expect(f.submissions).toEqual([]);
      f.state.sendStep = undefined;
      yield* Deferred.succeed(started, undefined);
      expect(yield* Fiber.join(delivery)).toBe(clientId);
      expect(f.submissions).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect.each([
    { startsAgent: true, timeout: AGENT_START_TIMEOUT, seconds: 150 },
    { startsAgent: false, timeout: DELIVERY_RUNTIME_TIMEOUT, seconds: 30 },
  ])("gives up on a step that never ends, names it and cancels the send: %o", (step) => {
    const f = heldAttentionHarness();
    return Effect.gen(function* () {
      let canceled = false;
      f.state.sendStep = {
        name: "a new session to open",
        since: 0,
        startsAgent: step.startsAgent,
      };
      f.state.beforeSubmit = Effect.never.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            canceled = true;
          }),
        ),
      );
      const delivery = yield* send.pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(step.timeout);
      expect((yield* Fiber.join(delivery)).message).toContain(
        `it waited ${step.seconds} seconds for a new session to open`,
      );
      expect(canceled).toBe(true);
      f.state.beforeSubmit = undefined;
      expect(yield* send).toBe(clientId);
      expect(f.submissions).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  });
});
