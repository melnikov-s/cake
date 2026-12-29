import { Schema } from "effect";
import { IntegrationIcon, IntegrationIconName } from "./icons";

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
  onlyHostTools: Schema.optionalKey(Schema.Boolean),
  attachments: Schema.optionalKey(Schema.Boolean),
  configure: Schema.optionalKey(Schema.Boolean),
  receipts: Schema.optionalKey(Schema.Boolean),
  recover: Schema.optionalKey(Schema.Boolean),
  remoteWorkspace: Schema.optionalKey(Schema.Boolean),
  toolPrune: Schema.optionalKey(Schema.Boolean),
});

export const IntegrationPluginInfo = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  /** The program that sessions run on, where the name alone could mean something else. */
  agentName: Schema.optionalKey(Schema.NonEmptyString),
  /** Built-in integrations only. */
  description: Schema.optionalKey(Schema.String),
  /** The user's choice, otherwise the integration's own. Pi has none. */
  icon: Schema.optionalKey(IntegrationIcon),
  /** `icon` is the user's choice. */
  iconChosen: Schema.optionalKey(Schema.Boolean),
  /** Why the integration's own icon is not used. Its sessions are unaffected. */
  iconError: Schema.optionalKey(Schema.String),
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

/** The same list for agents, who see an image's type and size but never its bytes. */
export const IntegrationPluginsSummary = Schema.Array(
  Schema.Struct({
    ...IntegrationPluginInfo.fields,
    icon: Schema.optionalKey(
      Schema.Union([
        IntegrationIconName,
        Schema.Struct({ mimeType: Schema.String, sizeBytes: Schema.Int }),
      ]),
    ),
  }),
);
export const summarizeIntegrationPlugins = (
  entries: readonly IntegrationPluginInfo[],
): typeof IntegrationPluginsSummary.Type =>
  entries.map(({ icon, ...entry }) => {
    if (icon === undefined) return entry;
    if (Schema.is(IntegrationIconName)(icon)) return { ...entry, icon };
    const { mimeType, data } = icon;
    const sizeBytes = Math.floor((data.replace(/=+$/, "").length * 3) / 4);
    return { ...entry, icon: { mimeType, sizeBytes } };
  });

export class IntegrationPluginError extends Schema.TaggedError<IntegrationPluginError>()(
  "IntegrationPluginError",
  { message: Schema.String },
) {}
