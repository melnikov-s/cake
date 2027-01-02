import { SpeechEndModel } from "../dictation/speech-end";
import { Schema } from "effect";
import {
  InstallIntegration,
  IntegrationPluginsSummary,
  RemoveIntegration,
  SetIntegrationEnabled,
  UpdateIntegration,
} from "../integrations/plugins";
import { AgentSetIntegrationIcon, integrationIconNames } from "../integrations/icons";
import {
  WidgetPackageInstall,
  WidgetPackageRemove,
  WidgetPackageName,
} from "../widgets/widget-packages";
import { piSettingsSchema, modelOptionSchema } from "../conversations/session-contract";
import { jsonValueSchema } from "../serialization/json-contract";
import {
  ModelPreset,
  TemporaryModelDefault,
  UtilityModel,
  SessionLabelMutation,
  SessionLabel,
} from "./application-data";
import { NonChatModelPreferences } from "../models/non-chat-model-data";
import { McpSettingsSnapshot, McpSettingsMutation } from "../pi/mcp-settings-data";
import { IntegrationCatalogInfo } from "../models/catalog";
import { IntegrationId } from "../models/integration-model-data";
import { NonChatModel } from "../models/non-chat-model-catalog";
import {
  ModelPresetCreateInput,
  ModelPresetUpdateInput,
  ModelPresetPrompt,
} from "../model-presets/model-preset-data";
import { VocabularyChange, VocabularyListInput, VocabularyPage } from "../dictation/vocabulary";
import { DictationState, DictationVoiceIds, TextProcessingMode } from "../dictation/dictation-data";
import { DesktopSharingInput, DesktopSharingState } from "../desktop/desktop-sharing-data";
import { Passkeys } from "../desktop/passkeys";
import { DesktopHostSelection } from "../desktop/desktop-host-data";
import { NativeMcpConfigEdit } from "../pi/mcp-config-validation";
import { TurnId } from "../conversations/conversation-data";
import { SpeechOutputSettings } from "../speech/speech-output-data";
import { SpeechOutputSpeed } from "../speech/speech-output-speed";
import { AgentListInput } from "../agent/agent-list-data";
import {
  SettingsGetInput,
  SettingsGetOutput,
  SettingsListInput,
  SettingsListOutput,
  SettingsUpdateInput,
  SettingsUpdateOutput,
} from "./settings-catalog";

import { ResourceIncidentReport, ResourceUse } from "./resource-use";
import { SettingsOpenInput } from "./settings-navigation";
import { speechInputControls } from "../../utils/speech-input-settings";

import { DictationDiscardFilter, DictationDiscardFilters } from "../dictation/discard-filters";

export const SpeechInputPreferencesView = Schema.Struct({
  speechStartThreshold: Schema.Finite,
  speechContinueThreshold: Schema.Finite,
  minimumSpeechMs: Schema.Finite,
  prerollMs: Schema.Finite,
  sendPauseSeconds: Schema.Finite,
  countdownDelaySeconds: Schema.Finite,
  maximumUtteranceSeconds: Schema.Finite,
  interruptionWords: Schema.Finite,
  interruptionWindowMs: Schema.Finite,
  interruptions: Schema.Boolean,
  shortCommands: Schema.Boolean,
  dictationVoiceIds: Schema.NullOr(DictationVoiceIds),
  dictationVoiceSend: Schema.Boolean,
  dictationSendPhrase: Schema.String,
  dictationDiscardFilters: DictationDiscardFilters,
});
/** Cake makes the ID of a label that an agent adds without one. */
const AgentLabelMutation = Schema.Union([
  Schema.TaggedStruct("AddLabel", {
    label: Schema.Struct({
      ...SessionLabelMutation.cases.AddLabel.fields.label.fields,
      id: Schema.optionalKey(SessionLabel.fields.id),
    }),
  }),
  SessionLabelMutation.cases.UpdateLabel,
  SessionLabelMutation.cases.MoveLabel,
  SessionLabelMutation.cases.DeleteLabel,
]);
const empty = Schema.Struct({});
const scope = Schema.Literals(["backend", "project"]);
const id = Schema.String.check(Schema.isUUID(4));
const provider = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const presetProjection = Schema.Struct({
  presets: Schema.Array(ModelPreset),
  defaultPresetId: Schema.optionalKey(id),
  temporaryDefaults: Schema.optionalKey(Schema.Array(TemporaryModelDefault)),
});
const providerModelType = Schema.Literals(["chat", "image", "classifier"]);
const integration = Schema.optionalKey(IntegrationId);
const providerListInput = Schema.Struct({
  integration,
  ...AgentListInput.fields,
  provider: Schema.optionalKey(provider),
  type: Schema.optionalKey(providerModelType),
});
const providerModelSummary = Schema.Struct({
  integration,
  id: Schema.String,
  provider: Schema.String,
  name: Schema.String,
  type: providerModelType,
  authenticated: Schema.Boolean,
  available: Schema.Boolean,
});
const listPageFields = {
  total: Schema.Int,
  offset: Schema.Int,
  nextOffset: Schema.NullOr(Schema.Int),
};
const providerCatalog = Schema.Struct({
  catalog: Schema.optionalKey(IntegrationCatalogInfo),
  ...listPageFields,
  items: Schema.Array(providerModelSummary),
});
const widgetPackageList = Schema.Struct({
  ...listPageFields,
  directory: Schema.String,
  items: Schema.Array(Schema.Struct({ name: WidgetPackageName, version: Schema.String })),
});
const modelsView = Schema.Struct({
  presets: Schema.Array(ModelPreset),
  defaultPresetId: Schema.NullOr(id),
  temporaryDefaults: Schema.Array(TemporaryModelDefault),
  utilityModel: Schema.NullOr(UtilityModel),
  /** Null means the utility model. */
  memoryRecallModel: Schema.NullOr(UtilityModel),
  /** Null means off. */
  speechEndModel: Schema.NullOr(SpeechEndModel),
  nonChatPreferences: NonChatModelPreferences,
});
const speechView = Schema.Struct({ ...SpeechOutputSettings.fields, enabled: Schema.Boolean });
const dictationView = Schema.Struct({
  state: Schema.NullOr(DictationState),
  enabled: Schema.Boolean,
  phase: Schema.Literals(["off", "paused", "preparing", "listening", "finishing", "error"]),
  deviceId: Schema.String,
  devices: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  busy: Schema.Boolean,
  installing: Schema.Boolean,
  textProcessingMode: TextProcessingMode,
  speechInput: SpeechInputPreferencesView,
  error: Schema.NullOr(Schema.String),
});

/** Data-only discovery contract. Backend settings execute in domain handlers; device interactions remain in the originating window. */
function setting<const Name extends string, Input extends Schema.Constraint>(
  name: Name,
  input: Input,
  summary: string,
  example: Record<string, Schema.Json> = {},
  output: Schema.ConstraintCodec<unknown, unknown, never, never> = jsonValueSchema,
  guidance: readonly string[] = [],
  /** What the result has besides `value`. */
  details: Record<string, Schema.ConstraintCodec<unknown, unknown, never, never>> = {},
) {
  return {
    command: name,
    input,
    invocation: Schema.Struct({ name: Schema.Literal(name), arguments: input }),
    summary,
    example,
    output,
    guidance,
    details,
  };
}

const mcpGuidance = [
  "Project scope means the calling Project Session's exact Working Directory, never an arbitrary path or the currently focused session. Cake Chat supports backend scope only.",
  "Call settings.mcp.get first and pass its revision. Stored values remain masked; preserve the stored-value placeholders to keep credentials. Secrets are never revealed through these operations.",
  "Project scope requires existing Project access. Native Pi validation and same-scope reload are unchanged. OAuth configuration is not authorization; authorize through Pi's existing interactive MCP flow.",
];

export const widgetPackageSettingsOperations = [
  setting(
    "settings.widgets.list",
    AgentListInput,
    "List installed widget package names/versions and directory; filter by query, page with offset/limit (20 default, 50 maximum).",
    {},
    widgetPackageList,
  ),
  setting(
    "settings.widgets.install",
    WidgetPackageInstall,
    "Install a user-approved npm registry dependency for widgets, without rebuilding Cake.",
    { specifier: "d3", userApproved: true },
    Schema.Struct({ installed: Schema.Literal(true), specifier: Schema.String }),
    [
      "Install only after an explicit user dependency request or explicit approval. Otherwise ask first. userApproved:true records that approval; it is not permission to invent approval.",
      "Packages are shared by all backend widgets, outside Cake's application node_modules. React and ReactDOM are provided by Cake; package paths, URLs and aliases are not supported.",
    ],
  ),
  setting(
    "settings.widgets.remove",
    WidgetPackageRemove,
    "Remove a shared widget dependency. Accepted artifact browser output remains usable.",
    { name: "d3" },
    Schema.Struct({ removed: Schema.Literal(true), name: WidgetPackageName }),
    [
      "Removal affects future compilation for all backend widgets. Previously accepted browser output is retained.",
    ],
  ),
] as const;

/** Catalog operations carry their own short guidance instead of the shared settings guidance. */
const settingsCatalogCommands: ReadonlySet<string> = new Set([
  "settings.list",
  "settings.get",
  "settings.update",
]);

const settingsCatalogOperations = [
  setting(
    "settings.list",
    SettingsListInput,
    "Start here. No input: setting categories with counts, plus where other settings live. category or query: that category's keys, values, types and changed defaults.",
    { category: "Cake Chat" },
    SettingsListOutput,
  ),
  setting(
    "settings.get",
    SettingsGetInput,
    "Read one setting by key: description, type, full value, default.",
    { key: "cakeChat.contextLimitTokens" },
    SettingsGetOutput,
  ),
  setting(
    "settings.update",
    SettingsUpdateInput,
    "Change one setting by key, live, through the Settings UI's own authority and limits. Returns previous and new values.",
    { key: "cakeChat.contextLimitTokens", value: 500_000 },
    SettingsUpdateOutput,
    [
      "Only when the user asks. Invalid values fail without changes. Prompts accept null to restore the default.",
      "cakeChat.contextLimitTokens returns effective; in a permanent chat effective.thisChat.limitTokens is where its next message starts a new context (the setting, or the model window minus room for one more step if that is less). A running reply may pass the setting, not the model's limit. Pi changes reload sessions when idle.",
    ],
  ),
] as const;

export const agentSettingsOperations = [
  ...settingsCatalogOperations,
  ...widgetPackageSettingsOperations,
  setting(
    "settings.integrations.list",
    empty.check(Schema.isMaxProperties(0)),
    "List built-in and installed integrations, on/off state, icons, capabilities, source paths and load errors.",
    {},
    IntegrationPluginsSummary,
  ),
  setting(
    "settings.integrations.install",
    InstallIntegration,
    "Ask the user to trust and install a TypeScript integration on the backend.",
    { path: "/absolute/path/to/integration.ts" },
    IntegrationPluginsSummary,
    [
      "Pass an absolute path to a standalone .ts file default-exporting a CakeIntegration (type-only imports from cake/integration-sdk and node: builtins).",
      "Requires interactive user confirmation. Code runs with full backend privileges. Cake saves the approved source; use settings.integrations.update after editing it.",
    ],
  ),
  setting(
    "settings.integrations.update",
    UpdateIntegration,
    "Ask the user to trust and swap in a new version of an installed integration, in place.",
    { id: "example" },
    IntegrationPluginsSummary,
    [
      "Re-reads path, default: the recorded install source. The default export must keep the same id. Requires interactive user confirmation of the path and SHA-256.",
      "Live sessions reconnect to the new instance; bound sessions stay available. The integration's data directory is kept.",
    ],
  ),
  setting(
    "settings.integrations.remove",
    RemoveIntegration,
    "Ask the user to remove an installed integration. Its sessions stay unavailable until reinstalled.",
    { id: "example" },
    IntegrationPluginsSummary,
    [
      "Requires interactive user confirmation. Built-in integrations cannot be removed; use settings.integrations.set-enabled.",
    ],
  ),
  setting(
    "settings.integrations.set-enabled",
    SetIntegrationEnabled,
    "Turn a built-in integration on or off. The choice survives restarts and app updates.",
    { id: "cake.example", enabled: true },
    IntegrationPluginsSummary,
    [
      "Only when the user asks. Applies to settings.integrations.list entries that have enabled; Pi is always on.",
      "While off, its code does not run and its models are not offered. Turning it off keeps sessions and history, but asks the user first if open sessions would close.",
    ],
  ),
  setting(
    "settings.integrations.set-icon",
    AgentSetIntegrationIcon,
    "Choose the icon that marks an integration's sessions, or return to its own with null.",
    { id: "example", icon: "lake" },
    IntegrationPluginsSummary,
    [
      `Only when the user asks. icon is one of ${integrationIconNames.join(", ")}, or {path} with an absolute or ~/ path to a local PNG, JPEG, GIF or WebP file of at most 750 KB. Never send image bytes.`,
      "Applies to every entry except Pi, on or off. The choice wins over the integration's own icon and survives restarts, updates and removal. iconChosen marks it.",
    ],
  ),
  setting(
    "settings.resources.get",
    empty,
    "Read what Cake itself uses: memory and cpu (now, last hour, last day, by part of Cake), diskWrites (last hour and day by file), whether any is too much, and recorded problems.",
    {},
    ResourceUse,
    [
      "memory is in bytes; measure footprint is what Activity Monitor's Memory column shows, resident counts shared pages repeatedly. cpu is in percent of one processor core, so several busy cores exceed 100. A peak is the highest one-minute value. null means this system cannot measure it.",
      "Counts only processes known to be Cake's: main process, windows, Electron helpers, bundled speech helpers. Agents, commands, terminals, MCP servers, editors and browser pages are in no number. widgets are separate and not in total.",
      "incidents: past violations, newest first. Read one with settings.resources.incident. The switch for alerts is execution.resourceAlerts in settings.get/update.",
      "diskWrites: bytes is the larger of systemBytes (macOS's count for Cake's main process) and countedBytes (Cake's own files). Databases, Pi transcripts and downloads are only in systemBytes. Commands and builds that agents start are separate processes and in neither.",
      'File labels show the end of the path, with IDs as *. An excess is also logged once as "Excessive resource use" in desktop.log or server.log.',
    ],
  ),
  setting(
    "settings.resources.incident",
    Schema.Struct({ id: Schema.NonEmptyString }),
    "Read one recorded violation: how use rose, which part of Cake caused it, the code that was running or keeping memory, and what Cake was doing.",
    { id: "00000000-0000-4000-8000-000000000000" },
    ResourceIncidentReport,
    [
      "id comes from incidents in settings.resources.get. prompt holds the evidence as JSON, the same text that Investigate puts into the message field of a chat, where the user sends it. That chat is the Project Chat of projectPath, the registered project with Cake's source, or Cake Chat when projectPath is null. Cake keeps the 20 newest.",
    ],
  ),
  setting(
    "settings.pi.reload",
    empty,
    "Reload backend Pi resources for all sessions; busy sessions queue their reload.",
    {},
    piSettingsSchema,
  ),
  setting(
    "settings.models.get",
    empty,
    "Inspect model presets/default, utility and memory recall models, and backend image/classifier preferences.",
    {},
    modelsView,
  ),
  setting(
    "settings.presets.create",
    ModelPresetCreateInput,
    "Create a chat-model preset. Omit integration for Pi, or set a named integration and omit provider and modelId for its default. Optional prompt text is saved in a Markdown file; promptFile can reference an existing file under Cake home/prompts.",
    {
      name: "My model",
      provider: "openai",
      modelId: "gpt-5.4",
      thinkingLevel: "high",
      fastMode: false,
    },
    presetProjection,
  ),
  setting(
    "settings.presets.update",
    ModelPresetUpdateInput,
    "Update a preset by identity. Omit prompt to preserve its file; supply prompt (including an empty string) to write exact file contents.",
    {},
    presetProjection,
  ),
  setting(
    "settings.presets.prompt",
    Schema.Struct({ id }),
    "Read a preset’s current Markdown prompt file and exact contents.",
    {},
    ModelPresetPrompt,
  ),
  setting(
    "settings.presets.reorder",
    Schema.Struct({ ids: Schema.Array(id).check(Schema.isMaxLength(100)) }),
    "Reorder the complete preset list by identity.",
    { ids: [] },
    presetProjection,
  ),
  setting(
    "settings.presets.remove",
    Schema.Struct({ id }),
    "Remove a preset.",
    {},
    presetProjection,
  ),
  setting(
    "settings.providers.list",
    providerListInput,
    "List models. Specify integration for its providers, options and defaults, even before login; filter provider/type/query, page with offset/limit (20 default, 50 maximum). Use settings.providers.info for details.",
    {},
    providerCatalog,
  ),
  setting(
    "settings.providers.info",
    Schema.Struct({
      integration,
      provider,
      modelId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
      type: providerModelType,
    }),
    "Inspect one exact model's capabilities, authentication status and login methods; never stored credentials.",
    { provider: "openai", modelId: "gpt-5.4", type: "chat" },
    Schema.Union([modelOptionSchema, NonChatModel]),
  ),
  setting(
    "settings.providers.refresh",
    Schema.Struct({ integration }),
    "Refresh one integration or all installed catalogs; returns confirmation only, not the catalogs.",
    {},
    Schema.Struct({ refreshed: Schema.Literal(true) }),
  ),
  setting(
    "settings.providers.login",
    Schema.Struct({ integration, provider, authType: Schema.Literals(["api_key", "oauth"]) }),
    "Launch the existing provider API-key or OAuth flow on the originating device.",
    { provider: "openrouter", authType: "api_key" },
    Schema.Struct({ provider, authorized: Schema.Literal(true) }),
    [
      "Requires user interaction. API keys/codes are entered in the existing secure dialog, never tool arguments. This waits for the actual flow; cancellation or failure is not authorization.",
    ],
  ),
  setting(
    "settings.providers.logout",
    Schema.Struct({ integration, provider }),
    "Disconnect a provider through its integration's credential flow.",
    { provider: "openrouter" },
    Schema.Struct({ provider, disconnected: Schema.Literal(true) }),
  ),
  setting(
    "settings.mcp.get",
    Schema.Struct({ scope }),
    "Read masked native MCP configuration in backend or calling-Project scope.",
    { scope: "backend" },
    McpSettingsSnapshot,
    mcpGuidance,
  ),
  setting(
    "settings.mcp.update",
    Schema.Struct({
      scope,
      revision: McpSettingsMutation.fields.revision,
      name: McpSettingsMutation.fields.name,
      action: McpSettingsMutation.fields.action,
      config: Schema.optionalKey(NativeMcpConfigEdit),
    }),
    "Save, remove, enable or disable an MCP server through authorized native configuration and reload.",
    {
      scope: "backend",
      revision: "revision-from-get",
      name: "docs",
      action: "save",
      config: { command: "docs-mcp", args: [], exposure: "codemode" },
    },
    McpSettingsSnapshot,
    mcpGuidance,
  ),
  setting(
    "settings.mcp.native",
    Schema.Struct({
      name: McpSettingsMutation.fields.name,
      action: Schema.Literals(["login", "logout", "reconnect"]),
      sessionId: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      ),
    }),
    "Launch Pi's existing native MCP login/logout/reconnect command in an idle Project Session.",
    { name: "docs", action: "login", sessionId: "idle-project-session" },
    Schema.Struct({
      submitted: Schema.Literal(true),
      sessionId: Schema.String,
      turnId: TurnId,
      authorization: Schema.Literal("interactive-not-confirmed"),
    }),
    [
      "Omit sessionId to target the calling Project Session. The calling agent is busy during a tool call; Cake Chat can name an explicitly targeted idle Project Session instead. Requires its existing Project access and built-in MCP command.",
      "Submission is not authorization: follow Pi's existing dialogs/notices. No stored credentials or live connection status are returned.",
    ],
  ),
  setting(
    "settings.labels.get",
    empty,
    "Read global session labels in display order.",
    {},
    Schema.Array(SessionLabel),
  ),
  setting(
    "settings.labels.update",
    Schema.Struct({
      projectPath: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
      ),
      mutation: AgentLabelMutation,
    }),
    "Add, rename/recolor, reorder (zero-based) or remove a session label.",
    {
      projectPath: "/path/to/project",
      mutation: { _tag: "AddLabel", label: { name: "Ready to deploy", color: "green" } },
    },
    Schema.Array(SessionLabel),
    [
      "projectPath edits that registered project's own labels. Omit it for global labels, which every project has. session-labels.list gives each label's ID, scope and projectPath.",
      "Mutations: AddLabel {label:{name,color}}, UpdateLabel {labelId,name?,color?}, MoveLabel {labelId,index}, DeleteLabel {labelId}, which also takes the label off its sessions. Omit the ID of a new label.",
      "A Project Chat can edit global labels and its own project's labels.",
      "value lists the edited scope's labels in order. label is the one you changed.",
    ],
    {
      label: Schema.Struct({
        ...SessionLabel.fields,
        scope: Schema.Literals(["global", "project"]),
        projectPath: Schema.optionalKey(Schema.String),
      }),
      change: Schema.Literals(["added", "updated", "reordered", "removed"]),
    },
  ),
  setting(
    "settings.desktop.get",
    empty,
    "Inspect the originating desktop's host connection, sharing and Talk & Draw placement; not the backend host.",
    {},
    Schema.Struct({
      host: DesktopHostSelection,
      autoPlaceTalkAndDraw: Schema.Boolean,
      connected: Schema.Boolean,
      connecting: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
      sharing: Schema.NullOr(DesktopSharingState),
      passkeys: Schema.NullOr(Passkeys),
    }),
    [
      "passkeys: the devices that can sign in through browser sharing, without secrets. works: false means that a passkey belongs to an earlier address. Only the owner can add, rename or remove one, in Settings → Network & privacy → Passkeys.",
    ],
  ),
  setting(
    "settings.desktop.screen-capture",
    Schema.Struct({ autoPlaceTalkAndDraw: Schema.Boolean }),
    "Open Talk & Draw on a Sidecar iPad or other external display when available (true), or on the captured screen (false). Does not capture or record.",
    { autoPlaceTalkAndDraw: true },
    Schema.Struct({ autoPlaceTalkAndDraw: Schema.Boolean }),
  ),
  setting(
    "settings.desktop.sharing",
    DesktopSharingInput,
    "Configure browser sharing on the originating local desktop (unavailable on browser/remote-host Settings).",
    { enabled: false, bind: "127.0.0.1", port: 4317 },
    DesktopSharingState,
    [
      "Sharing resumes on restart after a successful enable. enabled: false keeps sharing off across restarts and keeps the saved settings. To turn it on again, pass all of sharing.preferences from settings.desktop.get.",
      "publicOrigin is the HTTPS address, where everybody has to sign in with a passkey or Google. Without Google and passkeys it admits nobody until the owner adds a device in Settings. It needs bind 127.0.0.1 and a fixed port.",
      "Only the owner, in Settings, can remove that address, change to or from one that passkeys belong to, turn off Google sign-in, approve accounts, or change the Google client. Without publicOrigin nobody signs in, and Cake refuses requests from the public internet.",
    ],
  ),
  setting(
    "settings.desktop.reconnect",
    empty,
    "Retry the originating desktop's selected backend connection.",
    {},
    Schema.Struct({ connected: Schema.Boolean }),
  ),
  setting(
    "settings.desktop.select-host",
    DesktopHostSelection,
    "Launch the originating desktop's existing host-selection/reload flow.",
    { kind: "local" },
    Schema.Struct({
      selectionRequested: Schema.Literal(true),
      receiptMayBeLost: Schema.Literal(true),
    }),
    [
      "Changing hosts reloads this desktop and may disconnect the tool before its receipt. It does not rebind or relocate the calling Project Session. Inspect on the reloaded desktop; do not retry blindly.",
    ],
  ),
  setting(
    "settings.speech.get",
    empty,
    "Read desktop speech settings: speech on or off, speaking speed, voice and its installation state.",
    {},
    speechView,
    [
      "localModel is Cake's own speech on this Mac: Phonon, or Pocket TTS on macOS 14. Until localModel.model.installed is true, it cannot speak. localModel.voices lists its voices with a description, and localModel.voice is the chosen one. localModel.oldDownloads are models that Cake no longer uses.",
      "voices.voices lists the voices of installed integrations. voices.selected is the chosen one of these, or null while Cake's own voice is chosen. modelId and voice name what speaks now, or what to download. A chosen voice that is not installed or available does not speak, and no other voice replaces it.",
    ],
  ),
  setting(
    "settings.speech.update",
    Schema.Union([
      Schema.Struct({ action: Schema.Literal("enable"), enabled: Schema.Boolean }),
      Schema.Struct({ action: Schema.Literal("speed"), speed: SpeechOutputSpeed }),
      Schema.Struct({
        action: Schema.Literals(["install", "cancel-install", "remove", "remove-old-downloads"]),
      }),
      Schema.Struct({ action: Schema.Literal("voice"), voice: Schema.NullOr(Schema.String) }),
      Schema.Struct({ action: Schema.Literal("remove-voice"), voice: Schema.String }),
    ]),
    "Change the originating desktop's speech output with the same controls as Settings → Voice & Dictation: speech on or off, speaking speed, the voice, and its model.",
    { action: "speed", speed: 1.2 },
    speechView,
    [
      "voice takes an id from localModel.voices or voices.voices, or null for the default voice. The next reply uses it. One of Phonon's voices needs no install of its own: Cake downloads its 256 KB with this action, or with the model. remove-voice deletes the download of an integration's voice.",
      "Speed is 1 to 2. install downloads the model of the chosen voice (134 MB for Phonon) and returns when it can speak. remove deletes Cake's own model from this Mac, and Cake cannot speak with it until the next install. remove-old-downloads deletes localModel.oldDownloads. Remove only when the user asks.",
    ],
  ),
  setting(
    "settings.dictation.vocabulary.list",
    VocabularyListInput,
    "Read local dictation vocabulary in bounded searchable pages with a revision for safe edits. Aliases discover acoustic candidates, never unconditional replacements.",
    { limit: 20 },
    VocabularyPage,
  ),
  setting(
    "settings.dictation.vocabulary.change",
    VocabularyChange,
    "Add, update or remove one known word or phrase. Read vocabulary.list first and pass expectedRevision; stale edits fail. Does not download models or change raw/utility processing.",
    { action: "add", expectedRevision: 0, text: "Binks", aliases: ["Banks"] },
    Schema.Struct({ revision: Schema.Int }),
    [
      "3–80 characters per spelling/alias, at most 5 aliases and 100 entries. Case/spacing-equivalent or shared spellings/aliases are rejected. Entries activate on the next utterance after the local vocabulary encoder is installed via settings.dictation.update action install-vocabulary (103 MB). No context or LLM cleanup is used.",
    ],
  ),
  setting(
    "settings.dictation.get",
    empty,
    "Inspect originating desktop dictation, including enrolledVoiceIds, speechInput.dictationVoiceIds (voice selection), speechInput.dictationDiscardFilters (whole-utterance discard rules), dictationVoiceSend (Submit message by voice), dictationSendPhrase, shared recognition/voice options, processing mode, installation and microphones; never audio. Read vocabulary with settings.dictation.vocabulary.list.",
    {},
    Schema.Struct({ ...dictationView.fields, enrolledVoiceIds: DictationVoiceIds }),
  ),
  setting(
    "settings.dictation.update",
    Schema.Union([
      Schema.Struct({ action: Schema.Literal("enable"), enabled: Schema.Boolean }),
      Schema.Struct({ action: Schema.Literal("processing"), mode: TextProcessingMode }),
      Schema.Struct({
        action: Schema.Literal("voices"),
        voiceIds: Schema.NullOr(DictationVoiceIds),
      }),
      Schema.Struct({
        action: Schema.Literal("voice-submit"),
        enabled: Schema.Boolean,
        phrase: Schema.optionalKey(Schema.String),
      }),
      Schema.Struct({
        action: Schema.Literal("speech-input-number"),
        key: Schema.Literals(speechInputControls.map((control) => control.key)),
        value: Schema.Finite,
      }),
      Schema.Struct({ action: Schema.Literal("interruptions"), enabled: Schema.Boolean }),
      Schema.Struct({ action: Schema.Literal("short-commands"), enabled: Schema.Boolean }),
      Schema.Struct({
        action: Schema.Literal("discard-filter-add"),
        filter: DictationDiscardFilter,
      }),
      Schema.Struct({
        action: Schema.Literal("discard-filter-edit"),
        index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        filter: DictationDiscardFilter,
      }),
      Schema.Struct({
        action: Schema.Literal("discard-filter-remove"),
        index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      }),
      Schema.Struct({ action: Schema.Literal("reset-speech-input") }),
      Schema.Struct({
        action: Schema.Literal("microphone"),
        deviceId: Schema.String.check(Schema.isMaxLength(4096)),
      }),
      Schema.Struct({
        action: Schema.Literals([
          "refresh-microphones",
          "install",
          "install-vocabulary",
          "cancel-install",
          "remove",
        ]),
      }),
      Schema.Struct({
        action: Schema.Literal("model-path"),
        path: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      }),
    ]),
    "Use the originating desktop's shared Voice & Dictation controls, including whose voice dictation and voice mode listen to (voices), whole-utterance discard filters (discard-filter-add/edit/remove), local recognition or optional utility cleanup, recognition model and microphone selection.",
    { action: "enable", enabled: false },
    dictationView,
    [
      "voices sets voiceIds: null for Everyone (default), ['me'] for Only my voice (any personal sample), or an array of enrolledVoiceIds from settings.dictation.get for Selected voices. An empty list blocks dictation and voice mode. Selection applies to dictation, its submit command, recordings and voice mode, also in the browser app. With a selection, about one in four short answers such as yes or stop is missed. Changing it restarts listening without removing the visible draft. Recording, identifying, renaming and deleting voice samples are user-only in Settings → Voice & Dictation → Allowed voices.",
      "voice-submit changes Submit message by voice and optionally its exact configured phrase. Case, surrounding whitespace and edge punctuation are ignored; extra words are not: send it now does not match send it. Requires a whole finalized utterance, separated from other speech by 1.5 seconds of detected quiet, never punctuation alone. Capture start or a draft edit starts a fresh utterance without an extra leading wait. Speech resuming before the quiet endpoint cancels that countdown; partial ASR results never submit. Applies to active capture by sealing speech and restarting with the latest policy. Raw and utility modes use recognized words, never cleanup output. speech-input-number uses the same bounds, step rounding and coupled limits as UI sliders; get returns effective values. interruptions, off by default, decides whether speech can interrupt a spoken answer in voice mode. It applies live, also in the browser app. While it is off, what the user says while the agent works or speaks is kept and sent when it is their turn or when they press Send, and short-commands, interruptionWords and interruptionWindowMs have no effect. short-commands affects voice-mode interruptions only. reset-speech-input restores speech input defaults without changing Allowed voices.",
      "discard-filter-add takes filter:{text,matchCase}; edit takes its zero-based index and filter; remove takes index. Read speechInput.dictationDiscardFilters via get. Stored spelling is preserved (1–256 characters). Matches ignore outer whitespace and edge punctuation, not internal whitespace/punctuation or extra words. Match case preserves case; otherwise comparison ignores case. Only finalized raw utterances are filtered before cleanup, never interim results, sentence mentions, typed drafts or cleanup output. Voice submit wins when the same utterance matches both. They apply to dictation, recordings and voice mode on every device. Rules apply live; no defaults are added.",
      "Desktop only. Enabling dictation can request microphone permission and record into the focused writing surface. Installing downloads the existing native model; install-vocabulary explicitly downloads a separate 103 MB local CTC encoder. cancel-install cancels either download. remove deletes Cake model data (including CTC) but preserves vocabulary. Empty vocabulary adds no inference. Active vocabulary adds a local CTC pass to each live revision; changes apply to the next utterance. model-path uses existing native manifest/path validation.",
    ],
  ),
  setting(
    "settings.open",
    SettingsOpenInput,
    "Open a Settings page or highlight a stable setting in the originating window. Requires the user's Agent navigation permission; never grants it or changes a setting.",
    { setting: "dictation.voiceSubmit" },
  ),
] as const;

export const AgentSettingsInvocation = Schema.Union(
  agentSettingsOperations.map((operation) => operation.invocation),
);
export type AgentSettingsInvocation = typeof AgentSettingsInvocation.Type;

/** Runs in a window, not on the backend. */
export const deviceSetting = (name: string) =>
  ["settings.mcp.native", "settings.providers.login", "settings.open"].includes(name) ||
  ["settings.integrations.", "settings.desktop.", "settings.dictation.", "settings.speech."].some(
    (prefix) => name.startsWith(prefix),
  );

/** Shared settings guidance, except for catalog operations whose help stays short. */
export const settingsOperationGuidance = (operation: {
  readonly command: string;
  readonly guidance: readonly string[];
}) =>
  settingsCatalogCommands.has(operation.command)
    ? operation.guidance
    : [
        deviceSetting(operation.command) ? windowSettingGuidance : backendSettingGuidance,
        ...agentSettingsGuidance,
        ...operation.guidance,
      ];

const windowSettingGuidance =
  "Runs in the Cake desktop window that this chat uses, so that window must be open. Without one the call fails: if Cake has just started, try again in a few seconds; otherwise ask the user to send a message in this chat from the desktop app.";
const backendSettingGuidance =
  "Runs on the selected backend through the same domain/services as manual Settings, without requiring a connected window. Appearance/editor/hotkeys are window-local; change them via settings.window.get/update.";
const agentSettingsGuidance = [
  "Scalar settings (Pi, model defaults, instructions, prompts, Cake Chat) change with settings.update; find keys with settings.list. Current chat model uses session.set-model.",
  "Cancellation does not undo a setting already saved. Interactive credentials and permissions remain user-owned; stored credentials are never returned.",
];
