import {
  DEFAULT_COMPACTION_SETTINGS,
  getShellConfig,
  type AgentSession,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  PiSettingUpdate,
  PiSettings,
} from "../../../contracts/conversations/session-contract";
import type { LimitShell } from "../../../integration-sdk";

/**
 * The value Pi has in effect: project over global over Pi's default. Per-model
 * overrides stay file-only. Pi does not validate settings files and throws on an
 * invalid token value; Settings then shows Pi's default so the user can repair it.
 */
function compactionTokens(
  settingsManager: SettingsManager,
  field: "reserveTokens" | "keepRecentTokens",
) {
  try {
    return field === "reserveTokens"
      ? settingsManager.getCompactionReserveTokens()
      : settingsManager.getCompactionKeepRecentTokens();
  } catch {
    return DEFAULT_COMPACTION_SETTINGS[field];
  }
}

export function projectPiSettings(
  settingsManager: SettingsManager,
  overrides: Partial<Pick<PiSettings, "autoCompact" | "steeringMode" | "followUpMode">> = {},
): PiSettings {
  const globalSettings = settingsManager.getGlobalSettings();
  return {
    defaultProvider: settingsManager.getDefaultProvider(),
    defaultModel: settingsManager.getDefaultModel(),
    defaultThinkingLevel: settingsManager.getDefaultThinkingLevel(),
    autoCompact: overrides.autoCompact ?? settingsManager.getCompactionEnabled(),
    compactionReserveTokens: compactionTokens(settingsManager, "reserveTokens"),
    compactionKeepRecentTokens: compactionTokens(settingsManager, "keepRecentTokens"),
    autoResizeImages: settingsManager.getImageAutoResize(),
    blockImages: settingsManager.getBlockImages(),
    enableSkillCommands: settingsManager.getEnableSkillCommands(),
    steeringMode: overrides.steeringMode ?? settingsManager.getSteeringMode(),
    followUpMode: overrides.followUpMode ?? settingsManager.getFollowUpMode(),
    transport: settingsManager.getTransport(),
    httpIdleTimeoutMs: settingsManager.getHttpIdleTimeoutMs(),
    hideThinkingBlock: settingsManager.getHideThinkingBlock(),
    mermaidRenderingMode: settingsManager.getMermaidRenderingMode(),
    showCacheMissNotices: settingsManager.getNotices().cacheMisses,
    collapseChangelog: settingsManager.getCollapseChangelog(),
    // Cake exposes the existing boolean control; Pi's "header" hides resource details too.
    quietStartup: settingsManager.getQuietStartup() !== false,
    doubleEscapeAction: settingsManager.getDoubleEscapeAction(),
    treeFilterMode: settingsManager.getTreeFilterMode(),
    anthropicExtraUsageWarning: settingsManager.getWarnings().anthropicExtraUsage ?? true,
    retryEnabled: globalSettings.retry?.enabled ?? true,
    defaultTools: globalSettings.defaultTools ?? null,
    codemodeInlineBudget: globalSettings.codemode?.inlineBudget ?? 0,
    shellPath: globalSettings.shellPath ?? "",
    shellCommandPrefix: globalSettings.shellCommandPrefix ?? "",
    npmCommand: globalSettings.npmCommand ?? [],
    packages: globalSettings.packages ?? [],
    extensions: globalSettings.extensions ?? [],
    skills: globalSettings.skills ?? [],
    prompts: globalSettings.prompts ?? [],
    reloadPending: false,
  };
}

/**
 * Keeps Pi's threshold and overflow auto-compaction on for this runtime only. Pi reads
 * the flag through `getCompactionEnabled()` at every check, and both `save()` and
 * `reload()` recompute its merged settings, so an `applyOverrides()` value would not
 * survive the runtime's own model selection. The user's saved setting is unchanged.
 */
export function keepAutoCompactionEnabled(settingsManager: SettingsManager) {
  settingsManager.getCompactionEnabled = () => true;
}

/** For a chat's sessions: the chat compacts by starting a new one, never with a model call. */
export function keepAutoCompactionDisabled(settingsManager: SettingsManager) {
  settingsManager.getCompactionEnabled = () => false;
}

/** For a chat's sessions: Pi runs every command in the shell that stops it at the time limit. */
export async function limitCommands(settingsManager: SettingsManager, limitShell: LimitShell) {
  const program = await limitShell(settingsManager.getShellPath() ?? getShellConfig().shell);
  settingsManager.getShellPath = () => program;
}

/** Settings Pi reads but offers no public setter for; Cake writes them to the settings file. */
export type PiDocumentSettingUpdate = Extract<
  PiSettingUpdate,
  {
    key:
      | "defaultTools"
      | "codemodeInlineBudget"
      | "compactionReserveTokens"
      | "compactionKeepRecentTokens";
  }
>;

export function isPiDocumentSetting(update: PiSettingUpdate): update is PiDocumentSettingUpdate {
  return (
    update.key === "defaultTools" ||
    update.key === "codemodeInlineBudget" ||
    update.key === "compactionReserveTokens" ||
    update.key === "compactionKeepRecentTokens"
  );
}

export function applyPiSetting(settingsManager: SettingsManager, update: PiSettingUpdate) {
  if (update.key === "defaultModel")
    settingsManager.setDefaultModelAndProvider(update.provider, update.modelId);
  else if (update.key === "defaultThinkingLevel")
    settingsManager.setDefaultThinkingLevel(update.value);
  else if (isPiDocumentSetting(update))
    throw new Error(
      `Pi has no setter for ${update.key}; persist it through the backend Pi settings service`,
    );
  else if (update.key === "autoCompact") settingsManager.setCompactionEnabled(update.value);
  else if (update.key === "autoResizeImages") settingsManager.setImageAutoResize(update.value);
  else if (update.key === "blockImages") settingsManager.setBlockImages(update.value);
  else if (update.key === "enableSkillCommands")
    settingsManager.setEnableSkillCommands(update.value);
  else if (update.key === "steeringMode") settingsManager.setSteeringMode(update.value);
  else if (update.key === "followUpMode") settingsManager.setFollowUpMode(update.value);
  else if (update.key === "transport") settingsManager.setTransport(update.value);
  else if (update.key === "httpIdleTimeoutMs") settingsManager.setHttpIdleTimeoutMs(update.value);
  else if (update.key === "hideThinkingBlock") settingsManager.setHideThinkingBlock(update.value);
  else if (update.key === "mermaidRenderingMode")
    settingsManager.setMermaidRenderingMode(update.value);
  else if (update.key === "showCacheMissNotices")
    settingsManager.setNotice("cacheMisses", update.value);
  else if (update.key === "collapseChangelog") settingsManager.setCollapseChangelog(update.value);
  else if (update.key === "quietStartup") settingsManager.setQuietStartup(update.value);
  else if (update.key === "doubleEscapeAction") settingsManager.setDoubleEscapeAction(update.value);
  else if (update.key === "treeFilterMode") settingsManager.setTreeFilterMode(update.value);
  else if (update.key === "anthropicExtraUsageWarning")
    settingsManager.setWarnings({
      ...settingsManager.getWarnings(),
      anthropicExtraUsage: update.value,
    });
  else if (update.key === "retryEnabled") settingsManager.setRetryEnabled(update.value);
  else if (update.key === "shellPath")
    settingsManager.setShellPath(update.value.trim() || undefined);
  else if (update.key === "shellCommandPrefix")
    settingsManager.setShellCommandPrefix(update.value.trim() || undefined);
  else if (update.key === "npmCommand")
    settingsManager.setNpmCommand(update.value.length > 0 ? [...update.value] : undefined);
  else if (update.key === "packages")
    settingsManager.setPackages(
      update.value.map((item) =>
        typeof item === "string"
          ? item
          : {
              ...item,
              extensions: item.extensions ? [...item.extensions] : undefined,
              skills: item.skills ? [...item.skills] : undefined,
              prompts: item.prompts ? [...item.prompts] : undefined,
              themes: item.themes ? [...item.themes] : undefined,
            },
      ),
    );
  else if (update.key === "extensions") settingsManager.setExtensionPaths([...update.value]);
  else if (update.key === "skills") settingsManager.setSkillPaths([...update.value]);
  else if (update.key === "prompts") settingsManager.setPromptTemplatePaths([...update.value]);
}

export function applyRuntimePiSetting(
  settingsManager: SettingsManager,
  session: AgentSession,
  update: PiSettingUpdate,
) {
  applyPiSetting(settingsManager, update);
  if (update.key === "autoCompact") session.setAutoCompactionEnabled(update.value);
  else if (update.key === "steeringMode") session.setSteeringMode(update.value);
  else if (update.key === "followUpMode") session.setFollowUpMode(update.value);
  else if (update.key === "transport") session.agent.transport = update.value;
  else if (update.key === "retryEnabled" && !update.value) session.abortRetry();
}
