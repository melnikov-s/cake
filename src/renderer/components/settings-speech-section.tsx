import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { SettingsOldSpeechDownloads } from "./settings-local-speech-section";
import { SettingsVoiceChoiceSection } from "./settings-voice-choice-section";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { SettingsToggle } from "./settings/settings-toggle";
import { Slider } from "./ui/slider";

export const SettingsSpeechSection = observer(function SettingsSpeechSection({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  return (
    <SettingsSection titleId="speech-output-title" title="Speech output">
      <SettingsGroup>
        <SettingsToggle
          id="setting-speech-enabled"
          label="Enable speech"
          description="Shows the voice mode button in chat."
          checked={speech.enabled}
          onChange={(enabled) => speech.setEnabled(enabled)}
        />
        <SettingsVoiceChoiceSection speech={speech} />
        <SettingsRow id="setting-speech-speed" controlId="speech-speed" label="Speaking speed">
          {(field) => (
            <div className="flex w-full items-center gap-3">
              <Slider
                {...field}
                min={1}
                max={2}
                step={0.01}
                value={speech.speed}
                disabled={speech.busy}
                aria-valuetext={`${speech.speed.toFixed(2)} times normal speed`}
                onValueChange={(speed) => {
                  speech.speedDraft = speed;
                }}
                onValueCommit={() => void speech.saveSpeed()}
              />
              <span className="w-10 shrink-0 text-right text-xs font-medium tabular-nums">
                {speech.speed.toFixed(2)}×
              </span>
            </div>
          )}
        </SettingsRow>
        <SettingsOldSpeechDownloads speech={speech} />
        <SettingsRow
          label="Voice diagnostics"
          description="Recent reply detection, speech timing and playback state, for a bug report."
          control="fit"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={speech.diagnosticsCopyStatus === "copying"}
            onClick={() => void speech.copyDiagnostics()}
          >
            {speech.diagnosticsCopyStatus === "copied"
              ? "Voice diagnostics copied"
              : speech.diagnosticsCopyStatus === "failed"
                ? "Copy failed — try again"
                : "Copy voice diagnostics"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      {speech.error && <Callout variant="error">{speech.error}</Callout>}
    </SettingsSection>
  );
});
