import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { CakeChatOverlaySettingsStore } from "../stores/CakeChatOverlaySettingsStore";
import { DEFAULT_CAKE_CHAT_OVERLAY_SHORTCUT } from "../../contracts/desktop/cake-chat-overlay-data";
import { HotkeyRecorder } from "./ui/hotkey-recorder";
import { Callout } from "./ui/callout";
import { SettingsToggle } from "./settings/settings-toggle";

export const SettingsCakeChatOverlaySection = observer(function SettingsCakeChatOverlaySection({
  store,
}: {
  store: CakeChatOverlaySettingsStore;
}) {
  return (
    <SettingsSection titleId="cake-chat-overlay-settings-title" title="Drop-down Cake Chat">
      <SettingsGroup>
        <SettingsRow
          label="Global shortcut"
          description="Opens Cake Chat from the top of the screen while another app is active."
          control="fit"
        >
          <HotkeyRecorder
            label="Drop-down Cake Chat"
            value={store.shortcut}
            defaultValue={DEFAULT_CAKE_CHAT_OVERLAY_SHORTCUT}
            onChange={(value) => void store.setShortcut(value)}
            onClear={() => void store.setShortcut("")}
            onReset={() => void store.setShortcut(DEFAULT_CAKE_CHAT_OVERLAY_SHORTCUT)}
          />
        </SettingsRow>
        <SettingsToggle
          id="setting-cake-chat-overlay-selected-text"
          label="Bring selected text along"
          description="Attach the active app’s selected text as a removable chip when opening the drop-down."
          checked={store.captureSelectedText}
          onChange={(enabled) => void store.setCaptureSelectedText(enabled)}
        />
      </SettingsGroup>
      <p className="px-0.5 text-xs text-muted-foreground">
        If macOS uses Command–` for window switching, choose another shortcut or disable “Move focus
        to next window” in System Settings.
      </p>
      {store.error && <Callout variant="error">{store.error}</Callout>}
    </SettingsSection>
  );
});
