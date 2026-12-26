import { it } from "@effect/vitest";
import { Clock, Effect, Logger } from "effect";
import { expect } from "vitest";
import { logSlowPhases, type PhaseTimer } from "../../../src/utils/slow-phases";

const run = Effect.fn("SlowPhasesTest.run")(function* <A, E>(
  use: (timer: PhaseTimer, advance: (ms: number) => void) => Effect.Effect<A, E>,
) {
  const clock = yield* Clock.Clock;
  let nanos = 0n;
  const messages: unknown[] = [];
  const advance = (ms: number) => {
    nanos += BigInt(ms) * 1_000_000n;
  };
  const exit = yield* logSlowPhases("test.lookup", "list", (timer) => use(timer, advance)).pipe(
    Effect.provideService(Clock.Clock, { ...clock, monotonicTimeNanosUnsafe: () => nanos }),
    Effect.provide(Logger.layer([Logger.make(({ message }) => void messages.push(message))])),
    Effect.exit,
  );
  return { exit, messages };
});

it.effect("logs each phase of a slow lookup, and nothing for a fast one", () =>
  Effect.gen(function* () {
    const slow = yield* run((timer, advance) =>
      Effect.sync(() => {
        advance(40);
        timer.enter("read");
        advance(200);
        timer.enter("list");
        advance(60);
        timer.count({ locations: 2_023 });
        return "PRIVATE_RESULT";
      }),
    );
    expect(slow.messages).toEqual([
      [
        "Slow session lookup",
        {
          operation: "test.lookup",
          completed: true,
          phase: "list",
          phasesMs: { list: 100, read: 200 },
          totalMs: 300,
          locations: 2_023,
        },
      ],
    ]);
    const fast = yield* run((_timer, advance) => Effect.sync(() => advance(249)));
    expect(fast.messages).toEqual([]);
  }),
);

it.effect("names the phase that failed, without the error", () =>
  Effect.gen(function* () {
    const { exit, messages } = yield* run((timer, advance) =>
      Effect.suspend(() => {
        timer.enter("read");
        advance(500);
        return Effect.fail("PRIVATE_FAILURE");
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(messages).toEqual([
      [
        "Slow session lookup",
        {
          operation: "test.lookup",
          completed: false,
          phase: "read",
          phasesMs: { list: 0, read: 500 },
          totalMs: 500,
        },
      ],
    ]);
    expect(JSON.stringify(messages)).not.toContain("PRIVATE");
  }),
);
