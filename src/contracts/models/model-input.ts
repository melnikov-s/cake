/** Shown when an image reaches an integration model that declares text-only input. */
export const imageInputUnsupportedMessage =
  "The selected model does not accept images. Remove the image or choose a model that supports images.";

interface InputModel {
  readonly provider: string;
  readonly id: string;
  /** Omitted input means text only, as in the catalog projection. */
  readonly input?: readonly ("text" | "image")[];
}
interface ModelChoice {
  readonly provider?: string;
  readonly modelId?: string;
}

/**
 * Whether a custom integration's active model declares image input.
 *
 * - A chosen model (provider and model ID) decides for itself.
 * - "Integration default" (no model ID) uses the catalog default model. With no
 *   declared default, the integration may pick any catalog model, so every
 *   catalog model must accept images.
 *
 * Undefined means the catalog gives no evidence: it lists no models, or the
 * chosen model is not in it. `capabilities.attachments` alone then decides.
 */
export function modelAcceptsImages(
  catalog: { readonly models: readonly InputModel[]; readonly defaults?: ModelChoice },
  choice?: ModelChoice,
): boolean | undefined {
  if (!catalog.models.length) return undefined;
  const target = choice?.modelId
    ? choice
    : catalog.defaults?.modelId
      ? catalog.defaults
      : undefined;
  const candidates = target
    ? catalog.models.filter(
        (model) =>
          model.id === target.modelId && (!target.provider || model.provider === target.provider),
      )
    : catalog.models;
  if (!candidates.length) return undefined;
  return candidates.every((model) => (model.input ?? ["text"]).includes("image"));
}
