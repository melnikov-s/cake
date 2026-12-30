import { Effect, Schedule } from "effect";

/** Real CLI subprocesses and persisted files don't publish all their changes (e.g. PID
 * exit or a new control request in their log). Only the predicate, never a tick count,
 * can finish the wait. The runner's test timeout remains the hang guard. */
export const processState = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({
      // test-time: process — Observe external state with no delivery channel, without busy-spinning.
      schedule: Schedule.spaced("10 millis").pipe(Schedule.setInputType<A>(), Schedule.passthrough),
      until: ready,
    }),
  );
