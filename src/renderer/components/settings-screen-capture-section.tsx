import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { ScreenCaptureAttachmentStore } from "../stores/ScreenCaptureAttachmentStore";
import { DEFAULT_CAPTURE_SHORTCUT } from "../../contracts/desktop/screen-capture-data";
import { HotkeyRecorder } from "./ui/hotkey-recorder";
import { Select } from "./ui/select";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

export const SettingsScreenCaptureSection = observer(function SettingsScreenCaptureSection({
  capture,
}: {
  capture: ScreenCaptureAttachmentStore;
}) {
  return (
    <SettingsSection
      titleId="screen-capture-title"
      title="Screen capture attachments"
      actions={
        <Button
          variant="outline"
          size="sm"
          disabled={capture.busy}
          onClick={() => void capture.capture()}
        >
          Capture screenshot
        </Button>
      }
    >
      <SettingsGroup>
        <SettingsRow
          label="Global shortcut"
          description="Capture any app into the active chat draft. Works while another app is active."
          control="fit"
        >
          <HotkeyRecorder
            label="Screen capture"
            value={capture.shortcut}
            defaultValue={DEFAULT_CAPTURE_SHORTCUT}
            onRecordingChange={(recording) => capture.setRecordingShortcut(recording)}
            onChange={(value) => capture.setShortcut(value)}
            onClear={() => capture.setShortcut("")}
            onReset={() => capture.setShortcut(DEFAULT_CAPTURE_SHORTCUT)}
          />
        </SettingsRow>
        <SettingsRow
          id="setting-capture-max-dimension"
          controlId="capture-max-dimension"
          label="Maximum image dimension"
          description="Caps the longest edge; smaller images are not enlarged."
        >
          {(field) => (
            <Select
              {...field}
              value={String(capture.maxDimension)}
              onChange={(event) => capture.setMaxDimension(Number(event.target.value))}
            >
              {[1024, 1536, 2048, 3072, 4096, 8192].map((size) => (
                <option key={size} value={size}>
                  {size}px{size === 2048 ? " (recommended)" : ""}
                </option>
              ))}
            </Select>
          )}
        </SettingsRow>
      </SettingsGroup>
      {capture.error && <Callout variant="error">{capture.error}</Callout>}
    </SettingsSection>
  );
});
