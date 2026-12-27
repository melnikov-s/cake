import { Effect, Option, Stream } from "effect";
import { noSourceUpdate, type SourceUpdate } from "../../contracts/application/source-update";
import { SourceUpdates } from "../../services/electron/SourceUpdates";
import { observeInterruptedWork } from "../projects/projectActivity";

/** Current first. A Cake that can't update itself has nothing to report. */
export const observe = Effect.fn("SourceUpdates.observe")(function* (connectionId: number) {
  const updates = yield* Effect.serviceOption(SourceUpdates);
  if (Option.isNone(updates)) return Stream.concat(Stream.succeed(noSourceUpdate), Stream.never);
  return Stream.zipLatestWith(
    updates.value.observe(connectionId),
    yield* observeInterruptedWork(),
    (update, work): SourceUpdate => ({ update, work }),
  );
});

export const start = Effect.fn("SourceUpdates.start")(function* () {
  const updates = yield* Effect.serviceOption(SourceUpdates);
  if (Option.isSome(updates)) yield* updates.value.start();
});
