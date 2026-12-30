import { Effect } from "effect";

/** A fixture can notify any number of readers, including from a synchronous SDK callback.
 * Subscribe before reading: a change during the read must wake the reader too. */
export function milestones() {
  let next = Promise.withResolvers<void>();
  const changed = () => {
    next.resolve();
    next = Promise.withResolvers<void>();
  };
  const until = Effect.fnUntraced(function* <A, E, R>(
    read: Effect.Effect<A, E, R>,
    ready: (value: A) => boolean,
  ) {
    for (;;) {
      const signal = next.promise;
      const value = yield* read;
      if (ready(value)) return value;
      yield* Effect.promise(() => signal);
    }
  });
  return { changed, until };
}
