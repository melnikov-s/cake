import { SpeechEndModel } from "../dictation/speech-end";
import { toDraft07JsonSchema } from "../serialization/json-contract";
import { Schema } from "effect";
import { piSettingUpdateSchema, type PiSettingUpdate } from "../conversations/session-contract";
import { CakeModelChoice, MergeQueueModelChoice } from "../model-presets/cake-model-selection";
import { NonChatModelReference } from "../models/non-chat-model-data";
import { CakePrompts } from "./cake-prompt-data";
import {
  TemporaryModelDefault,
  UtilityModel,
  DictationCleanupMinimumCharacters,
  RecentConversationCount,
} from "./application-data";
import { keepAwakeText } from "./keep-awake";
import { BrowserFavorites, BrowserHomeAddress } from "../browser/browser-preferences";
import { resourceAlertsText } from "./resource-use";
import { CAKE_CHAT_CONTEXT_LIMIT_CHOICES } from "../cake-chats/cake-chat-preferences";

/**
 * Data-only catalog of the scalar user settings that agents read and change by key through
 * settings.list/get/update. Each key executes through its existing backend authority (Cake's
 * application state or Pi's settings manager); the catalog only names and validates values.
 * Collection, credential, window and device settings keep their dedicated operations and are
 * named in `settingsElsewhere`. Discovery is progressive: categories first, then one category.
 */

/** Categories match the Settings UI pages, plus Pi's terminal-only settings. */
export const settingsCategories = [
  "Models",
  "Images",
  "Classifiers",
  "Agent",
  "Execution & resources",
  "Network & privacy",
  "Cake Chat",
  "Instructions & prompts",
  "Pi terminal",
  "Appearance",
  "Browser",
] as const;
type SettingsCategory = (typeof settingsCategories)[number];

export interface SettingDefinition {
  readonly key: string;
  readonly category: SettingsCategory;
  readonly label: string;
  readonly description: string;
  /** Validates an agent-supplied value with the same limits as the Settings control. */
  readonly value: Schema.ConstraintDecoder<unknown, never>;
  /** Human-readable value shape when the JSON Schema summary is not clear enough. */
  readonly type?: string;
}

const setting = (definition: SettingDefinition) => definition;

const modelChoiceType = (sources: string) =>
  `{source:${sources}} | {source:preset,presetId} | {source:model,model:{integration?,provider,modelId,thinkingLevel,fastMode?,options?}}`;

const promptKeys = [
  [
    "worktreeCommit",
    "Commit before merge",
    "Sent before merging a worktree with uncommitted work.",
  ],
  ["worktreeRebaseConflict", "Rebase conflict", "Sent when a worktree rebase conflicts."],
  ["worktreePreserveConflict", "Merge conflict", "Sent when a merge-preserving landing conflicts."],
  ["worktreeSquashConflict", "Squash conflict", "Sent when a squash landing conflicts."],
  ["worktreeSquashMessage", "Squash commit message", "Asks for a squash commit message."],
  [
    "dictationCleanup",
    "Utility cleanup prompt",
    "Voice & Dictation: instructions for optional utility-model cleanup of dictated text.",
  ],
  [
    "messageCleanup",
    "Message cleanup",
    "Instructions for cleaning up a chat message and its comments on send, when prompts.postProcessOnSend is on.",
  ],
] as const satisfies ReadonlyArray<readonly [keyof CakePrompts, string, string]>;
export const CakePromptKey = Schema.Literals(promptKeys.map(([key]) => key));

interface PiSettingMetadata {
  readonly category: SettingsCategory;
  readonly label: string;
  readonly description: string;
}
const piMetadata = {
  autoCompact: {
    category: "Agent",
    label: "Auto-compact",
    description: "Compact Project Session context automatically near the model window.",
  },
  compactionReserveTokens: {
    category: "Agent",
    label: "Compaction reserve",
    description:
      "Auto-compaction starts when fewer than this many context tokens remain free. Per-model overrides stay in Pi's settings file.",
  },
  compactionKeepRecentTokens: {
    category: "Agent",
    label: "Compaction keep recent",
    description: "Recent tokens a compaction keeps unsummarized.",
  },
  retryEnabled: {
    category: "Agent",
    label: "Automatic retry",
    description: "Retry transient provider failures.",
  },
  hideThinkingBlock: {
    category: "Agent",
    label: "Hide thinking",
    description: "Hide reasoning blocks.",
  },
  steeringMode: {
    category: "Agent",
    label: "Steering mode",
    description: "Deliver steering messages one at a time or all together.",
  },
  followUpMode: {
    category: "Agent",
    label: "Follow-up mode",
    description: "Deliver queued follow-up messages one at a time or all together.",
  },
  autoResizeImages: {
    category: "Agent",
    label: "Auto-resize images",
    description: "Resize large images before sending them to models.",
  },
  blockImages: {
    category: "Agent",
    label: "Block images",
    description: "Never send images to models.",
  },
  enableSkillCommands: {
    category: "Agent",
    label: "Skill commands",
    description: "Expose skills as slash commands.",
  },
  showCacheMissNotices: {
    category: "Agent",
    label: "Cache miss notices",
    description: "Show notices when a provider prompt cache misses.",
  },
  defaultTools: {
    category: "Execution & resources",
    label: "Default tools",
    description:
      "null restores Cake defaults (Pi's ordinary tools plus codemode), [] disables built-ins, plain names replace defaults, +name adds and -name removes. Codemode and tool search are the +codemode and +tool_search entries.",
  },
  codemodeInlineBudget: {
    category: "Execution & resources",
    label: "Codemode inline budget",
    description: "Characters of codemode output returned inline.",
  },
  shellPath: {
    category: "Execution & resources",
    label: "Shell path",
    description: "Shell used for bash; empty uses the default.",
  },
  shellCommandPrefix: {
    category: "Execution & resources",
    label: "Shell command prefix",
    description: "Prepended to every bash command; empty for none.",
  },
  npmCommand: {
    category: "Execution & resources",
    label: "npm command",
    description: "Command and arguments for package operations; [] uses npm.",
  },
  packages: {
    category: "Execution & resources",
    label: "Packages",
    description: "Pi package sources (paths, npm or git specifiers, or source objects).",
  },
  extensions: {
    category: "Execution & resources",
    label: "Extension paths",
    description: "Additional Pi extension paths.",
  },
  skills: {
    category: "Execution & resources",
    label: "Skill paths",
    description: "Additional Pi skill paths.",
  },
  prompts: {
    category: "Execution & resources",
    label: "Prompt paths",
    description: "Additional Pi prompt-template paths.",
  },
  transport: {
    category: "Network & privacy",
    label: "Transport",
    description: "Provider streaming transport.",
  },
  httpIdleTimeoutMs: {
    category: "Network & privacy",
    label: "HTTP idle timeout",
    description: "Milliseconds before an idle provider stream fails; 0 disables.",
  },
  anthropicExtraUsageWarning: {
    category: "Network & privacy",
    label: "Anthropic extra usage warning",
    description: "Warn before Anthropic extra-usage billing.",
  },
  mermaidRenderingMode: {
    category: "Pi terminal",
    label: "Mermaid rendering",
    description: "Pi terminal Mermaid rendering mode (not shown in Cake's Settings UI).",
  },
  collapseChangelog: {
    category: "Pi terminal",
    label: "Collapse changelog",
    description: "Collapse Pi's terminal changelog (not shown in Cake's Settings UI).",
  },
  quietStartup: {
    category: "Pi terminal",
    label: "Quiet startup",
    description: "Hide Pi's terminal startup details (not shown in Cake's Settings UI).",
  },
  doubleEscapeAction: {
    category: "Pi terminal",
    label: "Double-escape action",
    description: "Pi terminal double-Escape action (not shown in Cake's Settings UI).",
  },
  treeFilterMode: {
    category: "Pi terminal",
    label: "Tree filter",
    description: "Pi terminal session-tree filter (not shown in Cake's Settings UI).",
  },
} satisfies Record<
  Exclude<PiSettingUpdate["key"], "defaultModel" | "defaultThinkingLevel">,
  PiSettingMetadata
>;

// Imported Pi defaults remain compatible with the Pi CLI, not Cake settings.
const piDefinitions = piSettingUpdateSchema.members.flatMap((member) => {
  const key = member.fields.key.literal;
  if (key === "defaultModel" || key === "defaultThinkingLevel" || !("value" in member.fields))
    return [];
  return [
    setting({
      key: `pi.${key}`,
      ...piMetadata[key],
      value: member.fields.value,
      ...(key === "packages"
        ? { type: "[source | {source,autoload?,extensions?,skills?,prompts?,themes?}]" }
        : null),
    }),
  ];
});

export const settingsCatalog: readonly SettingDefinition[] = [
  setting({
    key: "execution.keepAwakeWhileAgentsWork",
    category: "Execution & resources",
    label: keepAwakeText.label,
    description: `${keepAwakeText.description} ${keepAwakeText.limits}`,
    value: Schema.Boolean,
  }),
  setting({
    key: "execution.resourceAlerts",
    category: "Execution & resources",
    label: resourceAlertsText.label,
    description: `${resourceAlertsText.description} ${resourceAlertsText.limits}`,
    value: Schema.Boolean,
  }),
  setting({
    key: "appearance.leftToolbar.autoHide",
    category: "Appearance",
    label: "Left toolbar Auto-hide",
    description:
      "Hide until the left edge is hovered or the reveal button is activated. Remembers the prior layout; Dynamic reveals as Full.",
    value: Schema.Boolean,
  }),
  setting({
    key: "appearance.leftToolbar.layout",
    category: "Appearance",
    label: "Left toolbar layout",
    description:
      "Full labels, Slim icons, or Dynamic expansion. Dynamic requires Auto-hide off; while on, Dynamic normalizes to Full. Disabling Auto-hide restores the prior layout.",
    value: Schema.Literals(["full", "slim", "dynamic"]),
  }),
  setting({
    key: "appearance.leftToolbar.recentCount",
    category: "Appearance",
    label: "Recent conversations",
    description:
      "Show up to 10 recently visited conversations above Projects. Set to 0 to hide Recents.",
    value: RecentConversationCount,
  }),
  setting({
    key: "browser.homePage",
    category: "Browser",
    label: "Home page",
    description:
      "Address the Home button and new browser pages open in projects without their own home page, and in global Cake Chat. Empty uses Google. One project's home page is browserDefaultUrl in its project settings.",
    value: BrowserHomeAddress,
    type: "address",
  }),
  setting({
    key: "browser.favorites",
    category: "Browser",
    label: "Favorites for all projects",
    description:
      "Favorites bar entries shown in every project and in global Cake Chat, in order. Writes replace the whole list, so include the ones to keep. One project's favorites are browserFavorites in its project settings.",
    value: BrowserFavorites,
    type: "[{name,url}]",
  }),
  setting({
    key: "cakeChat.contextLimitTokens",
    category: "Cake Chat",
    label: "Active context limit",
    description:
      "Global Cake Chat and Project Chat start a new context for the next message once they reach this limit, or 50,000 tokens below the model window if that is less (a quarter below it for windows under 200,000). A reply that passes this limit still finishes in its context. Only the model's limit moves a running reply to a new one.",
    value: Schema.Literals(CAKE_CHAT_CONTEXT_LIMIT_CHOICES),
  }),
  setting({
    key: "cakeChat.subagentDefaultModel",
    category: "Cake Chat",
    label: "Subagent default model",
    description: "Used when Cake Chat or Project Chat starts a subagent without choosing a model.",
    value: CakeModelChoice,
    type: modelChoiceType("default|inherit|utility"),
  }),
  setting({
    key: "models.defaultPreset",
    category: "Models",
    label: "Default model preset",
    description:
      "Preset ID (from settings.models.get) used for new chats and sessions. Changing it ends any temporary defaults. Null is only valid when there are no presets.",
    value: Schema.NullOr(Schema.String.check(Schema.isUUID(4))),
  }),
  setting({
    key: "models.temporaryDefaults",
    category: "Models",
    label: "Temporary default presets",
    description:
      "Presets used instead of the default for a while, newest first. The first one that has not expired applies; the default returns after the last. Omit until to keep one until it is removed. Writes replace the whole list, so include the entries to keep; [] returns to the default now.",
    value: Schema.Array(TemporaryModelDefault).check(Schema.isMaxLength(100)),
    type: "[{presetId,until?}], until is an ISO timestamp in the future",
  }),
  setting({
    key: "dictation.cleanupMinimumCharacters",
    category: "Instructions & prompts",
    label: "Minimum characters for speech cleanup",
    description:
      "Speech cleanup skips shorter transcripts. Counts Unicode code points, including whitespace. 0 removes the minimum. Does not apply to chat prompts.",
    value: DictationCleanupMinimumCharacters,
  }),
  setting({
    key: "models.utility",
    category: "Models",
    label: "Utility model",
    description: "Background-task model; null disables background utility calls.",
    value: Schema.NullOr(UtilityModel),
  }),
  setting({
    key: "models.memoryRecall",
    category: "Models",
    label: "Memory recall model",
    description:
      "Model that looks things up in past conversations for memory.recall; null uses the utility model.",
    value: Schema.NullOr(UtilityModel),
  }),
  setting({
    key: "models.speechEnd",
    category: "Models",
    label: "End-of-speech model",
    description:
      "Judges at each pause in voice mode whether the user has finished talking: finished sends after about 1 s, unfinished is never sent by itself: Cake waits until the user goes on or presses Send now. kind classifier or chat; null is off, so the pause setting alone decides. The user's words and the end of the last reply go to this model's provider at each pause. settings.providers.list {type} has the models.",
    value: Schema.NullOr(SpeechEndModel),
  }),
  setting({
    key: "models.mergeQueue",
    category: "Models",
    label: "Merge queue model",
    description:
      "Runs the sessions that Cake starts when the check of a merge batch fails, from the next one on. default is the default preset, as for any new session. If the model is unavailable, the queue stops. One project's own choice is mergeQueueModel in its project settings.",
    value: MergeQueueModelChoice,
    type: modelChoiceType("default|utility"),
  }),
  setting({
    key: "models.imagePreference",
    category: "Images",
    label: "Preferred image model",
    description:
      'What makes images when nobody names a model: {integration, provider, modelId} from settings.providers.list {type: "image"}. Without integration it is Pi\'s. null clears it.',
    value: Schema.NullOr(NonChatModelReference),
  }),
  setting({
    key: "models.classifierPreference",
    category: "Classifiers",
    label: "Preferred classifier model",
    description: "Advisory classifier model {provider, modelId}; null clears it.",
    value: Schema.NullOr(NonChatModelReference),
  }),
  ...piDefinitions,
  setting({
    key: "instructions.global",
    category: "Instructions & prompts",
    label: "Global instructions",
    description:
      "Universal guidance for all Cake chats, sessions, automations and subagents, except read-only subagents that start fresh. Empty clears; trimmed when saved.",
    value: Schema.String.check(Schema.isMaxLength(16_384)),
  }),
  ...(
    [
      [
        "durableChats",
        "Permanent-chat instructions",
        "Shared by Global Cake Chat and permanent Project Chats, including their side chats. Reuses existing Cake Chat instructions; not normal sessions.",
      ],
      [
        "userSessions",
        "User-session instructions",
        "Human-created normal sessions (MySession) and Project Session side chats; not delegated work.",
      ],
      [
        "delegatedSessions",
        "Delegated-session instructions",
        "Agent-delegated normal sessions and private subagents, except read-only ones that start fresh; not automations.",
      ],
    ] as const
  ).map(([scope, label, description]) =>
    setting({
      key: `instructions.${scope}`,
      category: "Instructions & prompts",
      label,
      description: `${description} Added alongside global guidance. Empty clears.`,
      value: Schema.String.check(Schema.isMaxLength(16_384)),
    }),
  ),
  setting({
    key: "prompts.postProcessOnSend",
    category: "Instructions & prompts",
    label: "Post-process prompts on send",
    description:
      "Use the utility model to correct dictation mistakes in chat messages and their comments before delivery. It gets recent messages and project names as context. The original stays with the message.",
    value: Schema.Boolean,
  }),
  ...promptKeys.map(([key, label, description]) =>
    setting({
      key: `prompts.${key}`,
      category: "Instructions & prompts",
      label,
      description: `${description} null restores the default text.`,
      value: Schema.NullOr(CakePrompts.fields[key]),
    }),
  ),
];

/** Settings changed through dedicated operations: collections, credentials, window, device. */
export const settingsElsewhere = [
  ["Trusted integrations (interactive approval) and their icons", "settings.integrations.*"],
  ["Model presets", "settings.models.get, settings.presets.*"],
  ["Provider accounts (credentials never exposed)", "settings.providers.*"],
  ["MCP servers (secrets masked)", "settings.mcp.*"],
  ["Session labels", "settings.labels.*"],
  ["Widget packages (explicit user approval)", "settings.widgets.*"],
  ["Cake Chat / Project Chat instructions", "settings.cake-chat.*, settings.project-chat.*"],
  [
    "Project settings",
    "project.settings.* (Project Session, own Project), projects.settings.* (global Cake Chat, any Project; Project Chat, own Project)",
  ],
  ["Appearance (the device that sent the message), hotkeys (this window)", "settings.window.*"],
  [
    "Create/import/apply color themes (the device that sent the message)",
    "themes.list/read/add/apply",
  ],
  [
    "Speech, dictation, host, sharing (this desktop)",
    "settings.speech.*, settings.dictation.*, settings.desktop.*",
  ],
  [
    "Dictation discard filters, voice submission, phrase, speech-input tuning",
    "settings.dictation.get/update",
  ],
  ["Open/highlight Settings (navigation permission)", "settings.open"],
  [
    "Cake's own resource use: memory, CPU, disk writes, network, leftover helpers, freezes and recorded problems (read-only)",
    "settings.resources.get, settings.resources.incident",
  ],
  ["Reload Pi resources", "settings.pi.reload"],
] as const;

/** Settings UI controls agents cannot change. */
export const settingsNotAgentWritable =
  "Provider API keys/OAuth tokens and MCP secrets (credentials); Allow agent session navigation (user-owned permission); OS shortcuts (OS-registered); turning off sign-in for browser sharing, changing to or from an address that passkeys belong to, and approving accounts (the owner confirms them); adding, renaming and removing passkeys, which settings.desktop.get only lists (the owner's, at the computer that runs Cake); browsers signed in through browser sharing: seeing them, signing them out, and stopping or allowing new sign-ins (the owner's security actions); Pi extension toggles and screen-capture size (tool gaps, not authorization restrictions).";

const settingKey = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

export const SettingsListInput = Schema.Struct({
  category: Schema.optionalKey(Schema.Literals(settingsCategories)),
  query: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
});
export interface SettingsListInput extends Schema.Schema.Type<typeof SettingsListInput> {}

/** Keys are validated against the catalog in the domain, keeping the schema small. */
export const SettingsGetInput = Schema.Struct({ key: settingKey });
export interface SettingsGetInput extends Schema.Schema.Type<typeof SettingsGetInput> {}

/** The value is validated against the key's own schema in the domain, giving a focused error. */
export const SettingsUpdateInput = Schema.Struct({ key: settingKey, value: Schema.Json });
export interface SettingsUpdateInput extends Schema.Schema.Type<typeof SettingsUpdateInput> {}

const SettingsOverview = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({ category: Schema.String, settings: Schema.Int, changed: Schema.Int }),
  ),
  elsewhere: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  notAgentWritable: Schema.String,
});

const SettingsRows = Schema.Struct({
  elsewhere: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  settings: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      value: Schema.Json,
      /** Present only when the value differs from the default. */
      default: Schema.optionalKey(Schema.Json),
      type: Schema.String,
    }),
  ),
});

export const SettingsListOutput = Schema.Union([SettingsOverview, SettingsRows]);

export const SettingsGetOutput = Schema.Struct({
  key: Schema.String,
  category: Schema.String,
  label: Schema.String,
  description: Schema.String,
  type: Schema.String,
  value: Schema.Json,
  default: Schema.Json,
  effective: Schema.optionalKey(Schema.Json),
});

export const SettingsUpdateOutput = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  previous: Schema.Json,
  value: Schema.Json,
  effective: Schema.optionalKey(Schema.Json),
});

/** The JSON Schema keywords the value-shape summary reads; other keywords are ignored. */
interface JsonSchemaNode {
  readonly type?: string;
  readonly enum?: ReadonlyArray<Schema.Json>;
  readonly anyOf?: ReadonlyArray<JsonSchemaNode>;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxLength?: number;
  readonly items?: JsonSchemaNode;
  readonly properties?: { readonly [name: string]: JsonSchemaNode };
}
const JsonSchemaNode: Schema.Codec<JsonSchemaNode> = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(Schema.Array(Schema.Json)),
  anyOf: Schema.optionalKey(Schema.Array(Schema.suspend(() => JsonSchemaNode))),
  minimum: Schema.optionalKey(Schema.Number),
  maximum: Schema.optionalKey(Schema.Number),
  maxLength: Schema.optionalKey(Schema.Number),
  items: Schema.optionalKey(Schema.suspend(() => JsonSchemaNode)),
  properties: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => JsonSchemaNode),
    ),
  ),
});

/** Terse value shape, e.g. `sse|auto`, `int 0–100000`, `string≤4096`, `{provider,modelId}`. */
function summarizeNode(node: JsonSchemaNode): string {
  const { anyOf, enum: choices, type, minimum, maximum } = node;
  if (choices) return choices.map((choice) => String(choice)).join("|");
  if (anyOf) return anyOf.map(summarizeNode).join(" | ");
  if (type === "boolean" || type === "null") return type;
  if (type === "integer" || type === "number") {
    const name = type === "integer" ? "int" : "number";
    if (minimum !== undefined && maximum !== undefined) return `${name} ${minimum}–${maximum}`;
    return minimum === undefined ? name : `${name}≥${minimum}`;
  }
  if (type === "string")
    return node.maxLength === undefined ? "string" : `string≤${node.maxLength}`;
  if (type === "array") return `[${node.items ? summarizeNode(node.items) : "value"}]`;
  if (type === "object" && node.properties) return `{${Object.keys(node.properties).join(",")}}`;
  return "value";
}

/** Compact value-shape text for settings.list/get, derived from the key's JSON Schema. */
export function settingTypeSummary(definition: SettingDefinition): string {
  return (
    definition.type ??
    summarizeNode(Schema.decodeUnknownSync(JsonSchemaNode)(toDraft07JsonSchema(definition.value)))
  );
}
