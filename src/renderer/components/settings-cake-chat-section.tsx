import { observer } from "r-state-tree/react";
import type { SettingsStore } from "../stores/SettingsStore";
import { Select } from "./ui/select";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import {
  CAKE_CHAT_CONTEXT_LIMIT_CHOICES,
  DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
} from "../../contracts/cake-chats/cake-chat-preferences";

export const SettingsCakeChatSection = observer(function SettingsCakeChatSection({
  settings,
}: {
  settings: SettingsStore;
}) {
  const store = settings.cakeChat;
  return (
    <section className="grid gap-1.5" aria-labelledby="cake-chat-settings-title">
      <h2 id="cake-chat-settings-title" className="px-0.5 text-xs font-semibold text-foreground">
        Cake Chat
      </h2>
      <div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50">
        <label className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-sm">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <strong className="text-xs font-medium text-foreground">Active context limit</strong>
            <small className="text-xs text-muted-foreground">
              Reset at this limit or the model window minus output room, whichever is smaller. Both
              permanent chats use topics and original messages for recall.
            </small>
          </span>
          <Select
            aria-label="Cake Chat active context limit"
            className="h-8 w-44 rounded-sm text-xs"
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
        </label>
        <SettingsModelChoiceField
          settings={settings}
          setting="subagentDefaultModel"
          label="Subagent default model"
          description="Used when Cake Chat starts a subagent without choosing a model."
        />
      </div>
    </section>
  );
});
