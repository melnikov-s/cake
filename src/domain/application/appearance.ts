import { Effect, Option } from "effect";
import type { AppearanceChange } from "../../contracts/application/appearance";
import { earlierAppearance } from "../../contracts/application/earlier-appearance";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { AppearanceStorage } from "../../services/storage/AppearanceStorage";
import { WindowStateStorage } from "../../services/storage/WindowStateStorage";

/** Takes over what earlier builds saved in the window state and application.json. Runs before a
 * window or another device can read Cake's appearance. A server without windows has only the second. */
export const initializeAppearance = Effect.fn("Appearance.initialize")(function* () {
  const windowState = yield* Effect.serviceOption(WindowStateStorage);
  const window = Option.isSome(windowState)
    ? yield* windowState.value.load().pipe(
        Effect.map(earlierAppearance),
        // The window reports this itself, and saves nothing over it.
        Effect.catch((error) =>
          Effect.logWarning(
            "The appearance saved in the window state could not be read",
            error,
          ).pipe(Effect.as(undefined)),
        ),
      )
    : undefined;
  const { todoListLayout } = yield* (yield* ApplicationState).current();
  yield* (yield* AppearanceStorage).importEarlier({
    ...(window ? { window } : null),
    ...(todoListLayout ? { todoListLayout } : null),
  });
});

export const getAppearance = Effect.fn("Appearance.get")(function* () {
  return yield* (yield* AppearanceStorage).current();
});

export const observeAppearance = Effect.fn("Appearance.observe")(function* () {
  return (yield* AppearanceStorage).changes();
});

export const changeCakeAppearance = Effect.fn("Appearance.change")(function* (
  change: AppearanceChange,
) {
  return yield* (yield* AppearanceStorage).change(change);
});
