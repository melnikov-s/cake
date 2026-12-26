import { Cause, Clock, Duration, Effect, Schedule, Stream } from "effect";
import { SleepBlocker } from "../../services/electron/SleepBlocker";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { runningWork, runningWorkChanges } from "../projects/projectActivity";

/**
 * Work without any event for this long counts as stuck. A development server that an agent left
 * running looks the same as a long test run, so this is also as long as either counts.
 */
const SILENCE_LIMIT = Duration.hours(1);

/**
 * One agent's end often starts the next: a report, a merge, a queued message. An idle Mac can sleep
 * within seconds of being allowed to, so it is not allowed to in between.
 */
const RELEASE_GRACE = Duration.seconds(30);

const decide = Effect.fn("KeepAwake.decide")(function* () {
  if (!(yield* ApplicationState).snapshot().keepAwakeWhileAgentsWork) return "off";
  const { lastEventAt } = yield* runningWork();
  if (lastEventAt === undefined) return "idle";
  const silence = (yield* Clock.currentTimeMillis) - lastEventAt;
  return silence < Duration.toMillis(SILENCE_LIMIT) ? "working" : "idle";
});

/** Keeps the computer from sleeping on its own while agents work, for as long as this runs. */
export const run = Effect.fn("KeepAwake.run")(function* () {
  const blocker = yield* SleepBlocker;
  const setting = (yield* ApplicationState).changes().pipe(
    Stream.map(({ state }) => state.keepAwakeWhileAgentsWork),
    Stream.changes,
    Stream.map(() => undefined),
  );
  // Becoming silent is not a change, and neither is the end of a silence.
  const minutes = Stream.fromSchedule(Schedule.spaced("1 minute")).pipe(
    Stream.map(() => undefined),
  );
  yield* Stream.mergeAll([yield* runningWorkChanges(), setting, minutes], {
    concurrency: "unbounded",
  }).pipe(
    Stream.mapEffect(decide),
    Stream.changes,
    Stream.switchMap((decision) =>
      decision === "idle"
        ? Stream.fromEffect(Effect.as(Effect.sleep(RELEASE_GRACE), false))
        : Stream.succeed(decision === "working"),
    ),
    Stream.changes,
    Stream.switchMap((hold) =>
      hold
        ? Stream.fromEffect(Effect.scoped(Effect.andThen(blocker.hold(), Effect.never)))
        : Stream.empty,
    ),
    Stream.runDrain,
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logError("Cake can no longer keep the computer awake", cause),
    ),
  );
});
