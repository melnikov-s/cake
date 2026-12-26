import { Effect } from "effect";
import {
  cakeDefaultModelConfiguration,
  isPiSelection,
  type CakeModelPresetCatalog,
} from "../../contracts/model-presets/cake-model-selection";
import type { ModelSelection } from "../../contracts/models/catalog";
import { ModelCatalogError } from "../../contracts/models/model-errors";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { resolveIntegrationModel } from "../model-preferences/integration-models";

type Presets = Pick<CakeModelPresetCatalog, "presets" | "defaultPresetId">;

/**
 * The default for a new session whose caller chose nothing, when an integration runs it. The
 * owner must be known before the session opens: omission alone would start Pi. Pi reads its own
 * default when it opens, so that case stays undefined.
 */
export function integrationDefault(catalog: Presets): ModelSelection | undefined {
  const selection = cakeDefaultModelConfiguration(catalog);
  return isPiSelection(selection) ? undefined : selection;
}

const chosenBy = (selection: ModelSelection, catalog: Presets | undefined) => {
  const preset = catalog?.presets.find((entry) => entry.id === selection.preset?.id);
  if (!preset) return undefined;
  return `${preset.id === catalog?.defaultPresetId ? "default preset" : "preset"} “${preset.name}”`;
};

const refuse = (problem: string, remedy: string) =>
  new ModelCatalogError({
    operation: "load",
    message: `${problem} Cake did not switch to another model. ${remedy}`,
  });

/** Fails, in words a user can act on, when the selected integration is off or missing. */
export const requireLaunchIntegration = Effect.fn("ModelPresets.requireLaunchIntegration")(
  function* (selection: ModelSelection, catalog?: Presets) {
    const id = selection.integration ?? "pi";
    const chosen = chosenBy(selection, catalog);
    return yield* (yield* IntegrationRegistry).get(id).pipe(
      // The registry knows whether it is off, failed to start or was never installed.
      Effect.mapError(({ message }) =>
        refuse(
          `${message.replace(/\.$/, "")}.${chosen ? ` The ${chosen} needs it.` : ""}`,
          "To start without it, choose another model.",
        ),
      ),
    );
  },
);

/**
 * Checks an integration's model with its owner before anything is created for a session. Never
 * substitutes: a different model or provider can change who gets billed. With `cached`, the last
 * known list of models is enough, so that a waiting message does not wait for a new one.
 */
export const requireLaunchModel = Effect.fn("ModelPresets.requireLaunchModel")(function* (
  selection: ModelSelection,
  catalog?: Presets,
  cached = false,
) {
  const { id, name } = yield* requireLaunchIntegration(selection, catalog);
  const chosen = chosenBy(selection, catalog);
  const model = selection.modelId
    ? `${selection.provider}/${selection.modelId}`
    : "its default model";
  return yield* resolveIntegrationModel(selection, cached).pipe(
    Effect.mapError((cause) => {
      const prefix = `${id}: `;
      const reason = cause.message.startsWith(prefix)
        ? cause.message.slice(prefix.length)
        : cause.message;
      return refuse(
        `${name} can’t use ${model}${chosen ? ` from the ${chosen}` : ""}: ${reason.replace(/\.$/, "")}.`,
        "Choose another model, or change the preset in Settings → Models.",
      );
    }),
  );
});
