import { observer } from "r-state-tree/react";
import { keepAwakeText } from "../../contracts/application/keep-awake";
import type { KeepAwakeSettingsStore } from "../stores/KeepAwakeSettingsStore";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsToggle } from "./settings/settings-toggle";

export const SettingsKeepAwakeSection = observer(function SettingsKeepAwakeSection({
  settings,
}: {
  settings: KeepAwakeSettingsStore;
}) {
  return (
    <SettingsSection titleId="sleep-title" title="Sleep">
      <SettingsGroup>
        <SettingsToggle
          id="setting-keep-awake"
          label={keepAwakeText.label}
          description={keepAwakeText.description}
          help={keepAwakeText.limits}
          checked={settings.enabled}
          disabled={settings.saving}
          onChange={(enabled) => void settings.setEnabled(enabled)}
        />
      </SettingsGroup>
    </SettingsSection>
  );
});
