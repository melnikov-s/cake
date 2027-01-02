import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import {
  DeliveredMessages,
  makeDeliveredMessagesLive,
} from "../../../../src/services/storage/DeliveredMessages";
import { inMemoryDeliveredMessages } from "../../../helpers/deliveredMessages";

const message = { id: crypto.randomUUID(), sessionId: "chat", operation: "prompt" };
const options = {
  withdrawn: () => "withdrawn",
  turnId: (turnId: string) => turnId,
  repeated: (turnId: string) => Effect.succeed(turnId),
};

const deliver = Effect.fnUntraced(function* <E>(effect: Effect.Effect<string, E>, id = message.id) {
  return yield* (yield* DeliveredMessages).once<string, E | string, never, never>(
    { ...message, id },
    options,
    effect,
  );
});

describe("DeliveredMessages", () => {
  it.effect("delivers a repeated ID once and returns the first answer", () =>
    Effect.gen(function* () {
      let runs = 0;
      const send = deliver(Effect.sync(() => `turn-${++runs}`));
      expect([yield* send, yield* send]).toEqual(["turn-1", "turn-1"]);
      expect(
        yield* deliver(
          Effect.sync(() => `turn-${++runs}`),
          crypto.randomUUID(),
        ),
      ).toBe("turn-2");
    }).pipe(Effect.provide(inMemoryDeliveredMessages)),
  );

  it.effect("finishes a delivery whose sender disconnected, and a repeat joins it", () =>
    Effect.gen(function* () {
      let runs = 0;
      const started = yield* Deferred.make<void>();
      const accept = yield* Deferred.make<void>();
      const send = deliver(
        Effect.gen(function* () {
          runs += 1;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(accept);
          return "turn";
        }),
      );
      const lost = yield* send.pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(lost);
      const repeats = yield* Effect.all([send, send], { concurrency: 2 }).pipe(Effect.forkChild);
      const checked = yield* Effect.flatMap(DeliveredMessages, (messages) =>
        messages.check(message.id),
      ).pipe(Effect.forkChild);
      yield* Deferred.succeed(accept, undefined);
      expect(yield* Fiber.join(repeats)).toEqual(["turn", "turn"]);
      expect(yield* Fiber.join(checked)).toBe("delivered");
      expect(runs).toBe(1);
    }).pipe(Effect.provide(inMemoryDeliveredMessages)),
  );

  it.effect("runs again after a failed delivery", () =>
    Effect.gen(function* () {
      expect(yield* deliver(Effect.fail("busy")).pipe(Effect.flip)).toBe("busy");
      expect(yield* deliver(Effect.succeed("turn"))).toBe("turn");
    }).pipe(Effect.provide(inMemoryDeliveredMessages)),
  );

  it.effect("refuses a message that was taken back, but never takes back a delivered one", () =>
    Effect.gen(function* () {
      const messages = yield* DeliveredMessages;
      expect(yield* messages.withdraw(message)).toBe("withdrawn");
      expect(yield* deliver(Effect.die("must not run")).pipe(Effect.flip)).toBe("withdrawn");
      const other = { ...message, id: crypto.randomUUID() };
      yield* deliver(Effect.succeed("turn"), other.id);
      expect(yield* messages.withdraw(other)).toBe("delivered");
    }).pipe(Effect.provide(inMemoryDeliveredMessages)),
  );

  it.effect("takes back a delivered message once, and only if it still waited", () =>
    Effect.gen(function* () {
      const messages = yield* DeliveredMessages;
      yield* deliver(Effect.succeed("turn"));
      expect(yield* messages.retract(message, Effect.succeed(false))).toBe("delivered");
      expect(yield* messages.check(message.id)).toBe("delivered");

      const removing = yield* Deferred.make<void>();
      const removed = yield* Deferred.make<boolean>();
      const remove = Deferred.succeed(removing, undefined).pipe(
        Effect.andThen(Deferred.await(removed)),
      );
      const first = yield* messages.retract(message, remove).pipe(Effect.forkChild);
      yield* Deferred.await(removing);
      // The page lost its connection and asks again.
      yield* Fiber.interrupt(first);
      yield* messages.stop(message.id);
      const again = yield* messages
        .retract(message, Effect.die("must not run"))
        .pipe(Effect.forkChild);
      const late = yield* deliver(Effect.die("must not run")).pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.succeed(removed, true);
      expect(yield* Fiber.join(again)).toBe("withdrawn");
      expect(yield* Fiber.join(late)).toBe("withdrawn");
    }).pipe(Effect.provide(inMemoryDeliveredMessages)),
  );

  it.effect("takes back a message whose delivery is stuck", () =>
    Effect.gen(function* () {
      const messages = yield* DeliveredMessages;
      const started = yield* Deferred.make<void>();
      const stuck = yield* deliver(
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      ).pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.await(started);
      yield* messages.stop(message.id);
      expect(yield* Fiber.join(stuck)).toBe("withdrawn");
      expect(yield* messages.withdraw(message)).toBe("withdrawn");
    }).pipe(Effect.provide(inMemoryDeliveredMessages)),
  );

  it.effect("recognises a repeat after a restart", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "cake-delivered-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true })),
      );
      const run = (effect: Effect.Effect<string>) =>
        deliver(effect).pipe(Effect.provide(makeDeliveredMessagesLive(directory)));
      expect(yield* run(Effect.succeed("turn"))).toBe("turn");
      expect(yield* run(Effect.die("must not run"))).toBe("turn");
    }),
  );
});
