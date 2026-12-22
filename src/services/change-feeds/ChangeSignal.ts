import { Effect, PubSub, Stream } from "effect";

/**
 * Says that something changed, without saying what: subscribers read the current state again.
 * `notify` is synchronous, so a plain callback can call it right after it changed that state.
 */
export const makeChangeSignal = Effect.fn("ChangeSignal.make")(function* () {
  const signals = yield* PubSub.unbounded<void>();
  return {
    notify: () => {
      PubSub.publishUnsafe(signals, undefined);
    },
    /** Emits once subscribed, so a reader cannot miss a change before that. Bursts are merged. */
    changes: () =>
      Stream.unwrap(
        PubSub.subscribe(signals).pipe(
          Effect.map((subscription) =>
            Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(subscription)),
          ),
        ),
      ).pipe(Stream.buffer({ capacity: 1, strategy: "sliding" })),
  };
});
