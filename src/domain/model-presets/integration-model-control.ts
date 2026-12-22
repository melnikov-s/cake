import { Effect } from "effect";
import {
  isPiSelection,
  type CakeModelPresetCatalog,
  type ExplicitCakeModelSelection,
} from "../../contracts/model-presets/cake-model-selection";
import type { IntegrationModelControl } from "../../contracts/models/integration-model-control";
import { ModelCatalogError } from "../../contracts/models/model-errors";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { modelDirectory } from "../model-preferences/integration-models";
import { requireLaunchModel } from "./launch-model";

/** Pi is not one of them: it runs whatever names no integration. */
const enabledIntegrations = Effect.fn("ModelPresets.enabledIntegrations")(function* () {
  const all = yield* (yield* IntegrationRegistry).list();
  return all.filter((entry) => entry.id !== "pi");
});

const integrationCatalog = Effect.fn("ModelPresets.integrationCatalog")(function* (
  requested: string,
) {
  const enabled = yield* enabledIntegrations();
  const wanted = requested.toLowerCase();
  const named = enabled.filter((entry) => entry.name.toLowerCase() === wanted);
  const id =
    enabled.find((entry) => entry.id === requested)?.id ??
    (named.length === 1 ? named[0]?.id : undefined);
  if (id === undefined) {
    // The registry knows whether a missing one is off, failed to start or was never installed.
    const reason = yield* (yield* IntegrationRegistry).get(requested).pipe(
      Effect.as("Pi models come from presets."),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    const available = enabled.map((entry) => `${entry.id} (${entry.name})`).join(", ");
    return yield* new ModelCatalogError({
      operation: "load",
      message: `${reason} Turned on now: ${available || "none"}.`,
    });
  }
  const { integrations, models } = yield* modelDirectory(id);
  const info = integrations[0];
  if (!info) return yield* Effect.die(new Error(`Missing catalog of ${id}`));
  return { info, models };
});

/** Asks a chosen integration before anything is saved or started for a session. Pi checks its own
 * models when the session opens. */
export const requireIntegrationModel = Effect.fn("ModelPresets.requireIntegrationModel")(function* (
  selection: ExplicitCakeModelSelection,
  presets: CakeModelPresetCatalog,
) {
  if (!isPiSelection(selection)) yield* requireLaunchModel(selection, presets);
});

export const makeIntegrationModelControl = (
  run: <A, E>(effect: Effect.Effect<A, E, IntegrationRegistry>, signal: AbortSignal) => Promise<A>,
  presets: () => CakeModelPresetCatalog,
): IntegrationModelControl => ({
  list: (signal) => run(enabledIntegrations(), signal),
  catalog: (integration, signal) => run(integrationCatalog(integration), signal),
  check: (selection, signal) =>
    run(
      Effect.suspend(() => requireIntegrationModel(selection, presets())),
      signal,
    ),
});
