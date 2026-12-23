import { PresetContext } from "./preset-context";
import { Effect, Schema } from "effect";
import type { ModelPreset, UtilityModel } from "../application/application-data";
import { ThinkingLevel } from "../models/catalog";
import { integrationSelectionFields, validModelIdentity } from "../models/integration-model-data";

const trimmed = (maximum: number) =>
  Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(maximum)));

/** Cake tool input: a preset name or an execution-ready configuration. */
export const ExplicitCakeModelSelection = Schema.Struct({
  ...integrationSelectionFields,
  preset: Schema.optionalKey(PresetContext),
  provider: Schema.Trim.check(Schema.isMaxLength(256)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  modelId: Schema.Trim.check(Schema.isMaxLength(512)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
  ),
  thinkingLevel: ThinkingLevel,
  fastMode: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
}).check(validModelIdentity);

/** What a reference in message text carries: an exact selection, plus how to show it. */
export const ModelReferenceSelection = ExplicitCakeModelSelection.pipe(
  Schema.fieldsAssign({
    presetName: Schema.optionalKey(Schema.String),
    integrationName: Schema.optionalKey(Schema.String),
    /** Credentials that stay in the preset. Launching reads them from there. */
    withheldOptions: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
).check(validModelIdentity);
export interface ModelReferenceSelection extends Schema.Schema.Type<
  typeof ModelReferenceSelection
> {}

/** An agent can pass a reference on as it is, so nothing in it gets lost along the way. */
export const CakeModelSelection = Schema.Union([
  trimmed(80).annotate({
    description: "Configured Cake model preset name. Strings are never raw model IDs.",
  }),
  ModelReferenceSelection,
]);

export const integrationModelGuidance =
  'For an integration ("use X"), find it with models.list, then pass a model from models.list {integration}. For a <cake-model> reference in a message, pass its JSON unchanged; a reference alone is not a launch request. If the integration is off or refuses the model, nothing starts: report it, never substitute another model, integration or Pi.';

export type ExplicitCakeModelSelection = typeof ExplicitCakeModelSelection.Type;
export type CakeModelSelection = typeof CakeModelSelection.Type;

/**
 * A stored Cake Chat model choice. Each
 * setting has its own unstored default source.
 * - default: the configured default model preset.
 * - inherit: Cake Chat's current model, thinking level, and Fast mode.
 * - utility: the configured utility model (Fast mode off).
 * - preset: one configured preset, referenced by ID so renames keep working.
 * - model: one explicit provider, model ID, thinking level, and Fast mode.
 */
export const CakeModelChoice = Schema.Union([
  Schema.Struct({ source: Schema.Literal("default") }),
  Schema.Struct({ source: Schema.Literal("inherit") }),
  Schema.Struct({ source: Schema.Literal("utility") }),
  Schema.Struct({
    source: Schema.Literal("preset"),
    presetId: Schema.String.check(Schema.isUUID(4)),
  }),
  Schema.Struct({ source: Schema.Literal("model"), model: ExplicitCakeModelSelection }),
]);
export type CakeModelChoice = typeof CakeModelChoice.Type;

/**
 * Which launch path is resolving a model. An omitted model on a `session` launch (sessions,
 * drafts, children, workflow agents, and Project Session subagents) uses the default preset;
 * on a Cake Chat `subagent` launch it follows the catalog's `subagentDefaultModel` setting
 * (absent means `inherit`).
 */
export type CakeModelLaunch = "session" | "subagent";

/** Cake-owned model configuration snapshot read at operation execution time. */
export interface CakeModelPresetCatalog {
  readonly presets: readonly ModelPreset[];
  /** The default that applies now, temporary or not. */
  readonly defaultPresetId?: string;
  /** Present while temporary defaults apply: that default, then the ones it falls back to. */
  readonly defaultPresetOrder?: readonly string[];
  readonly utilityModel?: UtilityModel;
  readonly subagentDefaultModel?: CakeModelChoice;
}

export const isPiSelection = (selection?: { readonly integration?: string }) =>
  (selection?.integration ?? "pi") === "pi";

/** Permanent chats use local Pi, even when ordinary sessions default to another integration. */
export function coordinatorModelCatalog(catalog?: CakeModelPresetCatalog): CakeModelPresetCatalog {
  if (!catalog) return { presets: [] };
  const presets = catalog.presets.filter(isPiSelection);
  const { defaultPresetOrder, ...rest } = catalog;
  const defaults = (defaultPresetOrder ?? [catalog.defaultPresetId]).flatMap(
    (id) => catalog.presets.find((preset) => preset.id === id) ?? [],
  );
  return {
    ...rest,
    presets,
    defaultPresetId: defaults.length
      ? (defaults.find((preset) => isPiSelection(preset)) ?? presets[0])?.id
      : undefined,
  };
}

/** Check preset ownership too: the caller may have sent a legacy, unqualified configuration. */
export function isCoordinatorSelection(
  selection: { readonly integration?: string; readonly preset?: { readonly id: string } },
  catalog?: Pick<CakeModelPresetCatalog, "presets">,
): boolean {
  return (
    isPiSelection(selection) &&
    (!selection.preset ||
      isPiSelection(catalog?.presets.find((preset) => preset.id === selection.preset?.id)))
  );
}

export const modelPresetConfiguration = (preset: ModelPreset): ExplicitCakeModelSelection => ({
  ...(preset.integration ? { integration: preset.integration } : null),
  ...(preset.options ? { options: preset.options } : null),
  provider: preset.provider,
  modelId: preset.modelId,
  thinkingLevel: preset.thinkingLevel,
  fastMode: preset.fastMode,
  preset: {
    id: preset.id,
    ...(preset.promptFile === undefined ? null : { promptFile: preset.promptFile }),
  },
});

export function cakeDefaultModelConfiguration(
  catalog: CakeModelPresetCatalog | undefined,
): ExplicitCakeModelSelection | undefined {
  const preset = catalog?.presets.find((entry) => entry.id === catalog.defaultPresetId);
  return preset && modelPresetConfiguration(preset);
}

export const missingCakeDefaultModel =
  "Choose a model to continue: no default model preset is configured. Create a preset in Settings → Models, or explicitly select a model.";

/** Why a permanent chat has no model, including a default that only sessions can follow. */
export function missingCoordinatorModel(
  catalog: Pick<CakeModelPresetCatalog, "presets" | "defaultPresetId"> | undefined,
): string {
  const preset = catalog?.presets.find((entry) => entry.id === catalog.defaultPresetId);
  if (!preset || isPiSelection(preset)) return missingCakeDefaultModel;
  return `Choose a Pi model to continue: Global Chat, Project Chats and Side Chats always run on Pi, and the default preset “${preset.name}” runs on ${preset.integration}. Select a model here, or add a Pi preset in Settings → Models.`;
}

/** Pi may offer the same provider and model ID, but on a different account and bill. */
export const piModelRequired = (work: string, selection: { readonly integration?: string }) =>
  `${work} on Pi, so it can’t use a model from the ${selection.integration} integration. Choose a Pi model to continue.`;
