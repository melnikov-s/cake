import { Schema } from "effect";

export const IntegrationId = Schema.NonEmptyString.check(Schema.isTrimmed());
export const IntegrationOptions = Schema.Record(Schema.String, Schema.Json);

export const integrationSelectionFields = {
  integration: Schema.optionalKey(IntegrationId),
  options: Schema.optionalKey(IntegrationOptions),
};

/** An empty pair delegates model choice (including no model) to the named integration. */
export const validModelIdentity = Schema.makeFilter(
  (value: { readonly integration?: string; readonly provider: string; readonly modelId: string }) =>
    !!(value.provider && value.modelId) ||
    (!!value.integration && value.integration !== "pi" && !value.provider && !value.modelId),
  { expected: "a provider and model ID, or a named integration's default" },
);

export const IntegrationOption = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  type: Schema.Literals(["string", "number", "boolean", "select"]),
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  default: Schema.optionalKey(Schema.Json),
  secret: Schema.optionalKey(Schema.Boolean),
});

export const IntegrationDefaults = Schema.Struct({
  provider: Schema.optionalKey(Schema.String),
  modelId: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(IntegrationOptions),
});

export const integrationCatalogFields = {
  integration: Schema.optionalKey(IntegrationId),
  options: Schema.optionalKey(Schema.Array(IntegrationOption)),
  defaults: Schema.optionalKey(IntegrationDefaults),
};
