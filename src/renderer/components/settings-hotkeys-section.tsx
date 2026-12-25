import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import { defaultHotkeyBinding, formatHotkey } from "@/lib/hotkeys";
import type { HotkeySettingsStore } from "@/stores/HotkeySettingsStore";
import { Button } from "./ui/button";
import { HotkeyRecorder } from "./ui/hotkey-recorder";

export const SettingsHotkeysSection = observer(function SettingsHotkeysSection({
  hotkeys,
}: {
  hotkeys: HotkeySettingsStore;
}) {
  const groups = ["Editor & tools", "Navigation", "Conversation"] as const;
  return (
    <div className="grid gap-5">
      <div className="flex items-center justify-between gap-3 px-0.5">
        <p className="text-xs text-muted-foreground">
          Select a shortcut, then press the new keys. Backspace clears it.
        </p>
        <Button variant="outline" size="sm" onClick={() => hotkeys.resetAll()}>
          Reset all shortcuts
        </Button>
      </div>
      {groups.map((group) => (
        <SettingsSection key={group} titleId={`hotkeys-${group}`} title={group}>
          <SettingsGroup>
            {hotkeys.definitions
              .filter((definition) => definition.group === group)
              .map((definition) => (
                <SettingsRow
                  key={definition.id}
                  id={`setting-hotkey-${definition.id}`}
                  label={definition.label}
                  description={definition.description}
                  control="fit"
                >
                  <HotkeyRecorder
                    label={definition.label}
                    value={hotkeys.bindingFor(definition.id)}
                    defaultValue={defaultHotkeyBinding(definition.id)}
                    onChange={(binding) => hotkeys.assign(definition.id, binding)}
                    onClear={() => hotkeys.clear(definition.id)}
                    onReset={() => hotkeys.reset(definition.id)}
                  />
                </SettingsRow>
              ))}
            {group === "Navigation" && (
              <SettingsRow
                label="Previous or next recent item"
                description="Step through Recents in the project rail. Text editing keeps its selection keys. Fixed shortcut."
                control="fit"
              >
                <span className="shrink-0 font-mono text-xs font-medium text-foreground">
                  {formatHotkey("Shift+ArrowUp")} / {formatHotkey("Shift+ArrowDown")}
                </span>
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>
      ))}
    </div>
  );
});
