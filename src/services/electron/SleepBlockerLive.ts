import { Effect, Layer } from "effect";
import { powerSaveBlocker, type App } from "electron";
import { SleepBlocker } from "./SleepBlocker";

export const makeSleepBlockerLive = (application: Pick<App, "whenReady">) =>
  Layer.succeed(
    SleepBlocker,
    SleepBlocker.of({
      hold: Effect.fn("SleepBlocker.hold")(function* () {
        // Recovered work can run before Electron is ready.
        yield* Effect.promise(() => application.whenReady());
        yield* Effect.acquireRelease(
          Effect.sync(() => powerSaveBlocker.start("prevent-app-suspension")),
          (id) =>
            Effect.sync(() => powerSaveBlocker.stop(id)).pipe(
              Effect.andThen(Effect.logInfo("The computer may sleep again")),
            ),
        );
        yield* Effect.logInfo("Keeping the computer awake while agents work");
      }),
    }),
  );
