import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { SettingsStore } from "../stores/SettingsStore";
import { Select } from "./ui/select";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import {
  CAKE_CHAT_CONTEXT_LIMIT_CHOICES,
  DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
  cakeChatModelSettingDefaults,
} from "../../contracts/cake-chats/cake-chat-preferences";

export const SettingsCakeChatSection = observer(function SettingsCakeChatSection({
  settings,
}: {
  settings: SettingsStore;
}) {
  const store = settings.cakeChat;
  return (
    <SettingsSection titleId="cake-chat-settings-title" title="Cake Chat">
      <SettingsGroup>
        <SettingsRow
          id="setting-cake-chat-context-limit"
          label="Active context limit"
          description="The next message starts a new context at this limit, or 50,000 tokens below the model window if that is less. Windows under 200,000 tokens keep a quarter free."
        >
          {(field) => (
            <Select
              {...field}
              aria-label="Cake Chat active context limit"
              value={String(
                store.preferences.contextLimitTokens ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
              )}
              onChange={(event) => void store.setContextLimit(Number(event.target.value))}
            >
              {CAKE_CHAT_CONTEXT_LIMIT_CHOICES.map((tokens) => (
                <option key={tokens} value={tokens}>
                  {tokens.toLocaleString()} tokens
                  {tokens === DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS ? " (default)" : ""}
                </option>
              ))}
            </Select>
          )}
        </SettingsRow>
        <SettingsModelChoiceField
          id="setting-cake-chat-subagentDefaultModel"
          options={settings.modelChoiceOptions}
          value={store.preferences.subagentDefaultModel}
          fallback={cakeChatModelSettingDefaults.subagentDefaultModel}
          inheritsChat
          label="Subagent default model"
          description="Used when Cake Chat starts a subagent without choosing a model."
          onChange={(choice) =>
            void store.setModelChoice(
              "subagentDefaultModel",
              choice ?? cakeChatModelSettingDefaults.subagentDefaultModel,
            )
          }
        />
      </SettingsGroup>
    </SettingsSection>
  );
});
