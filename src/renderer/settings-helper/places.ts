import { Predicate } from "effect";
import type { SettingsPageId } from "../../contracts/application/settings-navigation";
import type { SettingsStore } from "../stores/SettingsStore";

export interface HelperPlace {
  readonly page: SettingsPageId;
  readonly targetId: string;
}

const place = (page: SettingsPageId, targetId: string): HelperPlace => ({ page, targetId });

interface BackendPlaces {
  readonly [key: string]: HelperPlace | ((settings: SettingsStore) => HelperPlace);
}

/** Where each setting of the backend catalog has its control. Some controls depend on another. */
const backendPlaces: BackendPlaces = {
  "execution.keepAwakeWhileAgentsWork": place("runtime", "setting-keep-awake"),
  "execution.resourceAlerts": place("resources", "setting-resource-alerts"),
  "appearance.leftToolbar.autoHide": place("appearance", "setting-left-toolbar-auto-hide"),
  "appearance.leftToolbar.layout": place("appearance", "setting-left-toolbar-layout"),
  "appearance.leftToolbar.recentCount": place("appearance", "setting-left-toolbar-recents"),
  "browser.homePage": place("browser", "setting-browser-home"),
  "cakeChat.contextLimitTokens": place("cake-chat", "setting-cake-chat-context-limit"),
  "cakeChat.subagentDefaultModel": place("cake-chat", "setting-cake-chat-subagentDefaultModel"),
  "models.defaultPreset": place("models", "model-presets-title"),
  "models.temporaryDefaults": place("models", "model-presets-title"),
  "models.utility": place("models", "utility-model-title"),
  "models.memoryRecall": place("models", "memory-recall-model-title"),
  "models.speechEnd": place("models", "speech-end-model-title"),
  "models.mergeQueue": place("models", "setting-merge-queue-model"),
  "models.imagePreference": place("images", "setting-image-preference"),
  "models.classifierPreference": place("classifiers", "setting-classifier-preference"),
  "dictation.cleanupMinimumCharacters": place("voice", "setting-cleanup-minimum-characters"),
  "instructions.global": place("prompts", "setting-global-custom-instructions"),
  "instructions.durableChats": place("prompts", "setting-cake-chat-instructions"),
  "instructions.userSessions": place("prompts", "setting-user-session-instructions"),
  "instructions.delegatedSessions": place("prompts", "setting-delegated-session-instructions"),
  "prompts.postProcessOnSend": place("prompts", "setting-post-process-prompts"),
  "prompts.messageCleanup": ({ cakePrompts }) =>
    place(
      "prompts",
      cakePrompts.postProcessOnSend
        ? "setting-prompt-message-cleanup"
        : "setting-post-process-prompts",
    ),
  "prompts.dictationCleanup": ({ dictation }) =>
    place(
      "voice",
      dictation.textProcessingMode === "utility"
        ? "setting-prompt-dictation-cleanup"
        : "setting-text-processing",
    ),
  "prompts.worktreeCommit": place("prompts", "setting-prompt-worktree-commit"),
  "prompts.worktreeRebaseConflict": place("prompts", "setting-prompt-worktree-rebase-conflict"),
  "prompts.worktreePreserveConflict": place("prompts", "setting-prompt-worktree-preserve-conflict"),
  "prompts.worktreeSquashConflict": place("prompts", "setting-prompt-worktree-squash-conflict"),
  "prompts.worktreeSquashMessage": place("prompts", "setting-prompt-worktree-squash-message"),
  "pi.autoCompact": place("agent", "setting-auto-compact"),
  "pi.compactionReserveTokens": place("agent", "setting-compaction-reserve-tokens"),
  "pi.compactionKeepRecentTokens": place("agent", "setting-compaction-keep-recent-tokens"),
  "pi.retryEnabled": place("agent", "setting-automatic-retry"),
  "pi.hideThinkingBlock": place("agent", "setting-hide-thinking"),
  "pi.steeringMode": place("agent", "setting-steering-mode"),
  "pi.followUpMode": place("agent", "setting-follow-up-mode"),
  "pi.autoResizeImages": place("agent", "setting-auto-resize-images"),
  "pi.blockImages": place("agent", "setting-block-images"),
  "pi.enableSkillCommands": place("agent", "setting-skill-commands"),
  "pi.showCacheMissNotices": place("agent", "setting-cache-miss-notices"),
  "pi.defaultTools": place("runtime", "setting-default-tools"),
  "pi.codemodeInlineBudget": place("runtime", "setting-codemode-inline-budget"),
  "pi.shellPath": place("runtime", "setting-shell-path"),
  "pi.shellCommandPrefix": place("runtime", "setting-shell-command-prefix"),
  "pi.npmCommand": place("runtime", "setting-npm-command"),
  "pi.packages": place("runtime", "setting-packages"),
  "pi.extensions": place("runtime", "setting-extension-paths"),
  "pi.skills": place("runtime", "setting-skill-paths"),
  "pi.prompts": place("runtime", "setting-prompt-paths"),
  "pi.transport": place("network", "setting-transport"),
  "pi.httpIdleTimeoutMs": place("network", "setting-http-idle-timeout"),
  "pi.anthropicExtraUsageWarning": place("network", "setting-anthropic-extra-usage-warning"),
};

/** Catalog settings without a control in Settings. He says what changed, with Undo beside it. */
export const settingsWithoutControl: ReadonlySet<string> = new Set([
  "browser.favorites",
  "pi.mermaidRenderingMode",
  "pi.collapseChangelog",
  "pi.quietStartup",
  "pi.doubleEscapeAction",
  "pi.treeFilterMode",
]);

export function backendPlace(key: string, settings: SettingsStore): HelperPlace | undefined {
  const known = backendPlaces[key];
  return Predicate.isFunction(known) ? known(settings) : known;
}

export interface ShownPlace extends HelperPlace {
  readonly key: string;
  readonly label: string;
  readonly about: string;
  readonly showOnly: string;
  readonly macOnly?: boolean;
}

const userOnly = "user only";
const byHand = "open only: the user edits this by hand";

/** What he can open and explain, but has no tool to change. */
export const shownPlaces: readonly ShownPlace[] = [
  {
    key: "providers",
    label: "Provider accounts and API keys",
    about: "Signing in to model providers, and their API keys.",
    showOnly: userOnly,
    ...place("providers", "providers-title"),
  },
  {
    key: "agentNavigation",
    label: "Allow agent session navigation",
    about: "The permission for agents to open sessions and settings in this window.",
    showOnly: userOnly,
    ...place("agent", "setting-agent-session-navigation"),
  },
  {
    key: "mcp.cakeServer",
    label: "Cake MCP server",
    about: "Lets other assistants on this computer control Cake, with a token.",
    showOnly: userOnly,
    ...place("mcp", "local-mcp-settings-title"),
  },
  {
    key: "mcp.servers",
    label: "MCP servers",
    about: "Servers that give agents more tools, with their commands, addresses and secrets.",
    showOnly: userOnly,
    ...place("mcp", "mcp-settings-title"),
  },
  {
    key: "remoteAccess",
    label: "Remote access",
    about: "Opening Cake from a phone or another computer: address, port and who may sign in.",
    showOnly: userOnly,
    macOnly: true,
    ...place("network", "setting-browser-sharing"),
  },
  {
    key: "passkeys",
    label: "Passkeys",
    about: "Devices that can sign in to Cake from outside. Added, renamed and removed here.",
    showOnly: userOnly,
    macOnly: true,
    ...place("network", "setting-passkeys"),
  },
  {
    key: "signedInBrowsers",
    label: "Signed-in browsers",
    about: "Which browsers are signed in, and signing them out.",
    showOnly: userOnly,
    ...place("network", "setting-signed-in-browsers"),
  },
  {
    key: "backendHost",
    label: "Cake backend",
    about: "Which computer this app connects to.",
    showOnly: userOnly,
    macOnly: true,
    ...place("runtime", "cake-backend-title"),
  },
  {
    key: "integrations",
    label: "Installed integrations",
    about: "Other agents and model sources. Installing one runs its code, so the user approves it.",
    showOnly: userOnly,
    ...place("integrations", "installed-integrations"),
  },
  {
    key: "widgetPackages",
    label: "Widget packages",
    about: "npm packages that widgets can load. Installing one needs the user's approval.",
    showOnly: userOnly,
    ...place("widget-packages", "widget-packages-title"),
  },
  {
    key: "extensions",
    label: "Pi extensions",
    about: "Turning installed Pi extensions on or off.",
    showOnly: userOnly,
    ...place("runtime", "extensions-title"),
  },
  {
    key: "cakeChat.overlayShortcut",
    label: "Drop-down Cake Chat shortcut",
    about: "The system-wide shortcut that opens Cake Chat over other apps.",
    showOnly: userOnly,
    macOnly: true,
    ...place("cake-chat", "cake-chat-overlay-settings-title"),
  },
  {
    key: "screenCapture.talkAndDrawShortcut",
    label: "Talk & Draw shortcut",
    about: "Take a screenshot and start recording speech while drawing.",
    showOnly: userOnly,
    macOnly: true,
    ...place("screen-capture", "setting-talk-and-draw-shortcut"),
  },
  {
    key: "screenCapture.shortcut",
    label: "Screen capture shortcut",
    about: "The system-wide shortcut that takes a screenshot into the chat.",
    showOnly: userOnly,
    macOnly: true,
    ...place("screen-capture", "screen-capture-title"),
  },
  {
    key: "models.presets",
    label: "Model presets",
    about: "Adding, editing and removing presets: model, thinking level and options.",
    showOnly: byHand,
    ...place("models", "model-presets-title"),
  },
  {
    key: "models.currentChat",
    label: "Current chat model",
    about: "The model and thinking level of the chat that was open before Settings.",
    showOnly: byHand,
    ...place("models", "pi-settings-title"),
  },
  {
    key: "sessionLabels",
    label: "Session labels",
    about: "The labels and colors that all projects share.",
    showOnly: byHand,
    ...place("labels", "session-labels-title"),
  },
  {
    key: "dictation.voiceSamples",
    label: "Voice samples",
    about: "Recording, renaming and deleting the voices that dictation can tell apart.",
    showOnly: userOnly,
    macOnly: true,
    ...place("voice", "setting-dictation-voices"),
  },
  {
    key: "dictation.model",
    label: "Dictation model download",
    about: "Downloading or removing the speech recognition model.",
    showOnly: byHand,
    macOnly: true,
    ...place("voice", "dictation-title"),
  },
  {
    key: "speech.download",
    label: "Speaking voice download",
    about: "Downloading or removing the voice that reads replies aloud.",
    showOnly: byHand,
    macOnly: true,
    ...place("voice", "speech-output-title"),
  },
  {
    key: "resources.use",
    label: "Resource use",
    about: "How much memory, CPU, disk and network Cake uses, and recorded problems.",
    showOnly: "open only: nothing to change here",
    ...place("resources", "memory-use-title"),
  },
];
