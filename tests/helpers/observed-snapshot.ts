import { Effect, Stream } from "effect";
import type { CakeSessionHandle } from "../../src/services/integrations/CakeSessionRuntimes";

/** The feed starts with the current snapshot and subscribes before reading it. Subsequent
 * notifications include incremental events, so ask for the whole projection again. */
export function observedState<A, E, R>(
  session: CakeSessionHandle,
  read: Effect.Effect<A, E, R>,
  matches: (value: A) => boolean,
) {
  return session.updates.pipe(
    Stream.mapEffect(() => read),
    Stream.filter(matches),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );
}

export function observedSnapshot(
  session: CakeSessionHandle,
  matches: (snapshot: Effect.Success<ReturnType<CakeSessionHandle["snapshot"]>>) => boolean,
) {
  return session.updates.pipe(
    Stream.mapEffect((update) =>
      update._tag === "Snapshot" ? Effect.succeed(update.snapshot) : session.snapshot(),
    ),
    Stream.filter(matches),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );
}
