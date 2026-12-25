import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { SettingsLocalSpeechSection } from "./settings-local-speech-section";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { SettingsToggle } from "./settings/settings-toggle";
import { IconButton } from "./ui/icon-button";
import { ReloadIcon } from "./ui/icons";
import { Slider } from "./ui/slider";

export const SettingsSpeechSection = observer(function SettingsSpeechSection({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  const selected = speech.settings?.voiceId ?? "";
  return (
    <SettingsSection titleId="speech-output-title" title="Speech output">
      <SettingsGroup>
        <SettingsToggle
          label="Enable speech"
          description="Shows the voice mode button in chat."
          checked={speech.enabled}
          onChange={(enabled) => speech.setEnabled(enabled)}
        />
        <SettingsRow
          controlId="speech-provider"
          label="Speech provider"
          description={
            speech.localModel && !speech.localModel.supported
              ? "Local output requires Apple Silicon and macOS 14 or later."
              : speech.localSelected
                ? "Runs on this Mac."
                : "Sends reply text to ElevenLabs."
          }
        >
          {(field) => (
            <Select
              {...field}
              value={speech.settings?.provider ?? "elevenlabs"}
              disabled={speech.busy || speech.installing || !speech.settings}
              onChange={(event) => void speech.selectProvider(event.target.value)}
            >
              <option value="elevenlabs">ElevenLabs (cloud)</option>
              <option value="pocket-tts" disabled={!speech.localModel?.supported}>
                Pocket TTS (on this Mac)
              </option>
            </Select>
          )}
        </SettingsRow>
        {speech.localSelected ? (
          <SettingsLocalSpeechSection speech={speech} />
        ) : (
          <>
            <SettingsRow
              controlId="speech-key"
              label="ElevenLabs API key"
              description={
                speech.settings?.keyConfigured
                  ? "Saved and encrypted on this Mac."
                  : "Will be encrypted on this Mac."
              }
              control="wide"
            >
              {(field) => (
                <>
                  <Input
                    {...field}
                    type="password"
                    autoComplete="off"
                    className="font-mono"
                    placeholder={speech.settings?.keyConfigured ? "••••••••••••••••" : undefined}
                    value={speech.apiKeyDraft}
                    disabled={speech.busy}
                    onChange={(event) => {
                      speech.apiKeyDraft = event.target.value;
                    }}
                  />
                  <Button
                    size="sm"
                    disabled={speech.busy || !speech.apiKeyDraft.trim()}
                    onClick={() => void speech.saveApiKey()}
                  >
                    Save key
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={speech.busy || !speech.settings?.keyConfigured}
                    onClick={() => void speech.removeApiKey()}
                  >
                    Remove key
                  </Button>
                </>
              )}
            </SettingsRow>
            <SettingsRow controlId="speech-voice" label="Voice">
              {(field) => (
                <>
                  <Select
                    {...field}
                    value={selected}
                    disabled={speech.busy}
                    onChange={(event) => void speech.selectVoice(event.target.value)}
                  >
                    <option value="">Choose a voice…</option>
                    {selected && !speech.voices.some((voice) => voice.id === selected) && (
                      <option value={selected}>{selected}</option>
                    )}
                    {speech.voices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}
                      </option>
                    ))}
                  </Select>
                  <IconButton
                    tooltip={speech.refreshing ? "Refreshing voices…" : "Refresh voices"}
                    disabled={speech.refreshing || !speech.settings?.keyConfigured}
                    onClick={() => void speech.refreshVoices()}
                  >
                    <ReloadIcon />
                  </IconButton>
                </>
              )}
            </SettingsRow>
          </>
        )}
        <SettingsRow controlId="speech-speed" label="Speaking speed">
          {(field) => (
            <div className="flex w-full items-center gap-3">
              <Slider
                {...field}
                min={1}
                max={speech.localSelected ? 2 : 1.2}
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
