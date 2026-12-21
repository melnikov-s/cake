import { Effect, Option, Schedule, Stream } from "effect";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { PiModels } from "../../services/pi/PiModels";

/** Tell every window to re-read the model directory. */
export const announceCatalogChange = Effect.fn("Models.announceCatalogChange")(function* () {
  const events = yield* Effect.serviceOption(ClientEvents);
  if (Option.isSome(events)) events.value.broadcast({ type: "models-catalog-changed" });
});

/**
 * Keep the catalog current without the user asking: check for new models at startup and every
 * four hours, and pass on changes to open sessions and windows. Pi limits how often a provider
 * is actually contacted, so a check soon after a refresh in Cake or Pi's CLI costs nothing.
 */
export const runCatalogWorker = Effect.fn("Models.runCatalogWorker")(function* () {
  const models = yield* PiModels;
  const sessions = yield* CakeSessionRuntimes;
  yield* models.catalogChanges().pipe(
    Stream.runForEach(() =>
      sessions.refreshModels().pipe(
        Effect.catch((error) =>
          Effect.logWarning("Some open sessions kept their previous models", error),
        ),
        Effect.andThen(announceCatalogChange()),
      ),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return yield* models.refreshStaleCatalog().pipe(
    // Expected offline. The saved catalog stays in use until the next check.
    Effect.catch((error) => Effect.logInfo("Model catalog check incomplete", error.message)),
    Effect.repeat(Schedule.spaced("4 hours")),
  );
});
