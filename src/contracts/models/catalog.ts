import { Schema } from "effect";
import type { IntegrationCatalog, IntegrationModel } from "../../integration-sdk";
import { PresetContext } from "../model-presets/preset-context";
import {
  integrationSelectionFields,
  integrationCatalogFields,
  validModelIdentity,
} from "./integration-model-data";

const nonEmptyBoundedString = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));

export const ThinkingLevel = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const CatalogModel = Schema.Struct({
  ...integrationCatalogFields,
  provider: nonEmptyBoundedString(256),
  providerName: nonEmptyBoundedString(512),
  id: nonEmptyBoundedString(512),
  name: nonEmptyBoundedString(1_024),
  reasoning: Schema.Boolean,
  supportedThinkingLevels: Schema.Array(ThinkingLevel).check(
    Schema.isMaxLength(7),
    Schema.isUnique(),
  ),
  fastMode: Schema.Boolean,
  input: Schema.Array(Schema.Literals(["text", "image"])).check(
    Schema.isMaxLength(2),
    Schema.isUnique(),
  ),
  authenticated: Schema.Boolean,
  available: Schema.Boolean,
  authSource: Schema.optionalKey(
    Schema.Literals([
      "stored",
      "runtime",
      "environment",
      "fallback",
      "models_json_key",
      "models_json_command",
    ]),
  ),
  authLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  authTypes: Schema.Array(Schema.Literals(["api_key", "oauth"])).check(
    Schema.isMaxLength(2),
    Schema.isUnique(),
  ),
});

export const ModelSelection = Schema.Struct({
  ...integrationSelectionFields,
  preset: Schema.optionalKey(PresetContext),
  provider: Schema.String.check(Schema.isMaxLength(256)),
  modelId: Schema.String.check(Schema.isMaxLength(512)),
  thinkingLevel: ThinkingLevel,
  fastMode: Schema.Boolean,
}).check(validModelIdentity);

export type ThinkingLevel = typeof ThinkingLevel.Type;
export interface CatalogModel extends Schema.Schema.Type<typeof CatalogModel> {}
export interface ModelSelection extends Schema.Schema.Type<typeof ModelSelection> {}
export const IntegrationCatalogInfo = Schema.Struct({
  integration: Schema.NonEmptyString,
  name: Schema.String,
  providers: Schema.Array(
    Schema.Struct({
      id: CatalogModel.fields.provider,
      name: CatalogModel.fields.providerName,
      authenticated: Schema.optionalKey(Schema.Boolean),
      authTypes: Schema.optionalKey(CatalogModel.fields.authTypes),
      authSource: Schema.optionalKey(Schema.String),
      authLabel: CatalogModel.fields.authLabel,
    }),
  ),

  options: integrationCatalogFields.options,
  defaults: integrationCatalogFields.defaults,
  error: Schema.optionalKey(Schema.String),
});
export interface IntegrationCatalogInfo extends Schema.Schema.Type<typeof IntegrationCatalogInfo> {}

export const ModelDirectory = Schema.Struct({
  integrations: Schema.Array(IntegrationCatalogInfo),
  models: Schema.Array(CatalogModel),
});
export interface ModelDirectory extends Schema.Schema.Type<typeof ModelDirectory> {}

export const optionDescriptors = (catalog: IntegrationCatalog, model?: IntegrationModel) => [
  ...new Map(
    [...(catalog.options ?? []), ...(model?.options ?? [])].map((option) => [option.id, option]),
  ).values(),
];

export function catalogRows(id: string, catalog: IntegrationCatalog): CatalogModel[] {
  const providers = new Map(catalog.providers.map((provider) => [provider.id, provider]));
  return catalog.models.map((model) => {
    const provider = providers.get(model.provider);
    const options = optionDescriptors(catalog, model);
    const levels = options
      .find((option) => option.id === "thinkingLevel")
      ?.choices?.filter(Schema.is(ThinkingLevel));
    const authSource = provider?.authSource;
    return {
      ...(id === "pi"
        ? null
        : {
            integration: id,
            options,
            ...(catalog.defaults ? { defaults: catalog.defaults } : null),
          }),
      provider: model.provider,
      providerName: provider?.name ?? model.provider,
      id: model.id,
      name: model.name,
      reasoning: model.reasoning ?? false,
      supportedThinkingLevels: levels ?? ["off"],
      fastMode: options.some((option) => option.id === "fastMode"),
      input: model.input ?? ["text"],
      authenticated: provider?.authenticated ?? true,
      available: model.available ?? provider?.authenticated ?? true,
      ...(authSource && Schema.is(CatalogModel.fields.authSource)(authSource)
        ? { authSource }
        : null),
      ...(provider?.authLabel ? { authLabel: provider.authLabel } : null),
      authTypes: provider?.authTypes ?? [],
    };
  });
}
