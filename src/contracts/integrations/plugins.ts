import { Schema } from "effect";

export const IntegrationCapabilities = Schema.Struct({
  tools: Schema.optionalKey(Schema.Boolean),
  steer: Schema.optionalKey(Schema.Boolean),
  queue: Schema.optionalKey(Schema.Boolean),
  queueEdit: Schema.optionalKey(Schema.Boolean),
  queuePause: Schema.optionalKey(Schema.Boolean),
  queueMove: Schema.optionalKey(Schema.Boolean),
  queueSendNow: Schema.optionalKey(Schema.Boolean),
  queueSteer: Schema.optionalKey(Schema.Boolean),
  fork: Schema.optionalKey(Schema.Boolean),
  attachments: Schema.optionalKey(Schema.Boolean),
  configure: Schema.optionalKey(Schema.Boolean),
  receipts: Schema.optionalKey(Schema.Boolean),
  recover: Schema.optionalKey(Schema.Boolean),
  remoteWorkspace: Schema.optionalKey(Schema.Boolean),
});

export const IntegrationPluginInfo = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  capabilities: Schema.optionalKey(IntegrationCapabilities),
  builtin: Schema.Boolean,
  path: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});
export interface IntegrationPluginInfo extends Schema.Schema.Type<typeof IntegrationPluginInfo> {}

export const InstallIntegration = Schema.Struct({ path: Schema.NonEmptyString });
export const RemoveIntegration = Schema.Struct({ id: Schema.NonEmptyString });
/** Re-approve and swap in place. `path` defaults to the source path recorded at install. */
export const UpdateIntegration = Schema.Struct({
  id: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.NonEmptyString),
});
export interface UpdateIntegration extends Schema.Schema.Type<typeof UpdateIntegration> {}
export const IntegrationPluginsList = Schema.Array(IntegrationPluginInfo);

export class IntegrationPluginError extends Schema.TaggedError<IntegrationPluginError>()(
  "IntegrationPluginError",
  { message: Schema.String },
) {}
