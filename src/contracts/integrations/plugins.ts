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
  /** The program that sessions run on, where the name alone could mean something else. */
  agentName: Schema.optionalKey(Schema.NonEmptyString),
  /** Built-in integrations only. */
  description: Schema.optionalKey(Schema.String),
  capabilities: Schema.optionalKey(IntegrationCapabilities),
  builtin: Schema.Boolean,
  /** Present only on built-in integrations the user can turn on or off. Others are always on. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Built-in integrations whose sessions can be read even while they cannot run. */
  readable: Schema.optionalKey(Schema.Boolean),
  /** An installed integration that uses a built-in integration's ID, with that built-in's name.
   * The installed one keeps running; the built-in is available once it is removed. */
  replacesBuiltin: Schema.optionalKey(Schema.NonEmptyString),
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
/** Turn a built-in integration on or off. */
export const SetIntegrationEnabled = Schema.Struct({
  id: Schema.NonEmptyString,
  enabled: Schema.Boolean,
});
export interface SetIntegrationEnabled extends Schema.Schema.Type<typeof SetIntegrationEnabled> {}
export const IntegrationPluginsList = Schema.Array(IntegrationPluginInfo);

export class IntegrationPluginError extends Schema.TaggedError<IntegrationPluginError>()(
  "IntegrationPluginError",
  { message: Schema.String },
) {}
