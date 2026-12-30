import { observer } from "r-state-tree/react";
import { localSpeechEngines } from "../../contracts/speech/local-speech-data";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { SettingsRow } from "./settings/settings-row";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000).toLocaleString()} MB`;

/** The model that Cake's own voices need. */
export const SettingsLocalSpeechSection = observer(function SettingsLocalSpeechSection({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  const state = speech.localModel;
  if (!state) return null;
  const { model } = state;
  if (!model)
    return (
      <SettingsRow
        label="Voice"
        description="This computer cannot speak. Cake's voices need Apple Silicon and macOS 14 or later."
      />
    );
  const { name } = localSpeechEngines[model.engine];
  return (
    <>
      <SettingsRow
        label={name}
        description={
          <span role="status" className="tabular-nums">
            {!speech.installing
              ? model.installed
                ? "Installed. Runs on this Mac."
                : `Not downloaded. Cake can't speak until you download ${name}.`
              : state.downloadedBytes < model.totalBytes
                ? `Downloading ${name}… ${(state.downloadedBytes / 1_000_000).toFixed(1)} / ${megabytes(model.totalBytes)}`
                : `Starting ${name} for the first time…`}
          </span>
        }
        control="fit"
      >
        {speech.installing ? (
          speech.canCancelDownload && (
            <Button variant="outline" size="sm" onClick={() => speech.cancelDownload()}>
              Cancel download
            </Button>
          )
        ) : model.installed ? (
          <Button
            variant="outline"
            size="sm"
            disabled={speech.busy}
            onClick={() => void speech.removeLocalModel()}
          >
            Remove {name}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={speech.busy || !state.engineAvailable}
            onClick={() => void speech.downloadVoice()}
          >
            Download {name} ({megabytes(model.totalBytes)})
          </Button>
        )}
      </SettingsRow>
      {!state.engineAvailable && (
        <Callout variant="error" className="m-3">
          Cake's bundled speech engine is missing. Reinstall or update Cake.
        </Callout>
      )}
      {state.message && (
        <Callout variant="error" className="m-3">
          {state.message}
        </Callout>
      )}
    </>
  );
});

/** Models of engines that Cake no longer uses. Shown only while there are some. */
export const SettingsOldSpeechDownloads = observer(function SettingsOldSpeechDownloads({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  const old = speech.localModel?.oldDownloads ?? [];
  if (!old.length) return null;
  return (
    <SettingsRow
      label="Old voice downloads"
      description={`${old.map(({ name }) => name).join(" and ")}. Cake no longer uses ${old.length > 1 ? "them" : "it"}.`}
      control="fit"
    >
      <Button
        variant="outline"
        size="sm"
        disabled={speech.busy || speech.installing}
        onClick={() => void speech.removeOldDownloads()}
      >
        Delete ({megabytes(old.reduce((total, { bytes }) => total + bytes, 0))})
      </Button>
    </SettingsRow>
  );
});
