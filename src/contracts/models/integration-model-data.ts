import { Schema } from "effect";

export const IntegrationId = Schema.NonEmptyString.check(Schema.isTrimmed());
export const IntegrationOptions = Schema.Record(Schema.String, Schema.Json);

export const integrationSelectionFields = {
  integration: Schema.optionalKey(IntegrationId),
  options: Schema.optionalKey(IntegrationOptions),
};

export const IntegrationOption = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  type: Schema.Literals(["string", "number", "boolean", "select"]),
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  default: Schema.optionalKey(Schema.Json),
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
