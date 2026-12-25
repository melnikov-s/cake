import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { observer } from "r-state-tree/react";
import type { AgentNavigationSettingsStore } from "../stores/AgentNavigationSettingsStore";
import { SettingsToggle } from "./settings/settings-toggle";

export const SettingsAgentNavigationSection = observer(function SettingsAgentNavigationSection({
  navigation,
}: {
  navigation: AgentNavigationSettingsStore;
}) {
  return (
    <SettingsSection titleId="agent-navigation-title" title="Cake navigation">
      <SettingsGroup>
        <SettingsToggle
          id="setting-agent-session-navigation"
          label="Allow agent session navigation"
          description="Let agents open existing Project Sessions in this window."
          checked={navigation.enabled}
          onChange={(enabled) => navigation.setEnabled(enabled)}
        />
      </SettingsGroup>
    </SettingsSection>
  );
});
