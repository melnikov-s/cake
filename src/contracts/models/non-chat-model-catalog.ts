import { Schema } from "effect";
import { PiNonChatModel } from "../pi/model-data";
import { IntegrationId } from "./integration-model-data";

/** A row of the list of image models and classifiers. Without `integration` it is Pi's. */
export const NonChatModel = Schema.Struct({
  ...PiNonChatModel.fields,
  integration: Schema.optionalKey(IntegrationId),
  integrationName: Schema.optionalKey(Schema.String),
  /** Where a prompt goes and what an image costs. */
  terms: Schema.optionalKey(Schema.String),
  /** Why it can't be used now. */
  unavailable: Schema.optionalKey(Schema.String),
});
export interface NonChatModel extends Schema.Schema.Type<typeof NonChatModel> {}
