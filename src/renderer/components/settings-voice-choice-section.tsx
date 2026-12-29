import { observer } from "r-state-tree/react";
import { localSpeechEngines } from "../../contracts/speech/local-speech-data";
import { chosenVoiceProblem } from "../../contracts/speech/speech-output-data";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { SettingsLocalSpeechSection } from "./settings-local-speech-section";
import { SettingsRow } from "./settings/settings-row";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Select } from "./ui/select";

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000).toLocaleString()} MB`;

/** The voice, and the download of the chosen one. */
export const SettingsVoiceChoiceSection = observer(function SettingsVoiceChoiceSection({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  const state = speech.voices;
  if (!state) return null;
  const { selected, voices } = state;
  const engine = speech.preferredModel?.engine;
  const chosen = speech.chosenVoice;
  return (
    <>
      {(voices.length > 0 || selected !== null) && (
        <SettingsRow id="setting-speech-voice" controlId="speech-voice" label="Voice">
          {(field) => (
            <Select
              {...field}
              value={selected ?? ""}
              disabled={speech.busy || speech.installing}
              onChange={(event) => void speech.selectVoice(event.target.value || null)}
            >
              <option value="">
                {engine
                  ? `${localSpeechEngines[engine].name}, ${localSpeechEngines[engine].voice.name} (default)`
                  : "Default"}
              </option>
              {voices.map(({ id, name, integration }) => (
                <option key={id} value={id}>
                  {integration}, {name}
                </option>
              ))}
              {selected !== null && !chosen && <option value={selected}>Unavailable voice</option>}
            </Select>
          )}
        </SettingsRow>
      )}
      {selected === null ? (
        <SettingsLocalSpeechSection speech={speech} />
      ) : !chosen || chosen.unavailable ? (
        <Callout variant="error" className="m-3">
          {chosenVoiceProblem(state)}
        </Callout>
      ) : (
        <SettingsRow
          label={[chosen.integration, chosen.language, `${chosen.name} voice`]
            .filter(Boolean)
            .join(", ")}
          description={
            <span role="status" className="tabular-nums">
              {chosen.totalBytes === undefined
                ? "From an installed integration."
                : state.downloading?.voice === chosen.id
                  ? `Downloading ${chosen.integration}… ${(state.downloading.downloadedBytes / 1_000_000).toFixed(1)} / ${megabytes(chosen.totalBytes)}`
                  : chosen.installed
                    ? "Installed. Runs on this Mac."
                    : "Runs on this Mac once downloaded. Nothing speaks until then."}
            </span>
          }
          control="fit"
        >
          {chosen.totalBytes === undefined ? null : speech.installing ? (
            speech.canCancelDownload && (
              <Button variant="outline" size="sm" onClick={() => speech.cancelDownload()}>
                Cancel download
              </Button>
            )
          ) : chosen.installed ? (
            <Button
              variant="outline"
              size="sm"
              disabled={speech.busy}
              onClick={() => void speech.removeVoice(chosen.id)}
            >
              Remove {chosen.integration}
            </Button>
          ) : (
            <Button size="sm" disabled={speech.busy} onClick={() => void speech.downloadVoice()}>
              Download {chosen.integration} ({megabytes(chosen.totalBytes)})
            </Button>
          )}
        </SettingsRow>
      )}
      {state.message && (
        <Callout variant="error" className="m-3">
          {state.message}
        </Callout>
      )}
    </>
  );
});
