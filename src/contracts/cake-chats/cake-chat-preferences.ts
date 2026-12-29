import type { CakeChatPreferences } from "../application/application-data";
import type { CakeModelChoice } from "../model-presets/cake-model-selection";

/** Absent contextLimitTokens uses this limit, or less if the model window is too small for it. It
 * applies between turns: only the model's own limit ends a reply that still works. */
export const DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS = 300_000;

/** The active-context limits offered by Settings and accepted from agents. */
export const CAKE_CHAT_CONTEXT_LIMIT_CHOICES = [
  32_000, 64_000, 128_000, 200_000, 300_000, 500_000, 1_000_000,
] as const;

export const defaultCakeChatPreferences = (): CakeChatPreferences => ({
  instructions: "",
});

/** Cake Chat preferences that choose a model with the shared model-choice interface. */
export type CakeChatModelSetting = "subagentDefaultModel";

/** Unstored defaults: an absent setting resolves to this source. */
export const cakeChatModelSettingDefaults = {
  subagentDefaultModel: { source: "inherit" },
} as const satisfies Record<CakeChatModelSetting, CakeModelChoice>;
