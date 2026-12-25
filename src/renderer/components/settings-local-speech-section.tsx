import { observer } from "r-state-tree/react";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { SettingsRow } from "./settings/settings-row";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

export const SettingsLocalSpeechSection = observer(function SettingsLocalSpeechSection({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  const model = speech.localModel;
  const size = model ? `${Math.round(model.totalBytes / 1_000_000)} MB` : "model data";
  const downloaded = ((model?.downloadedBytes ?? 0) / 1_000_000).toFixed(1);
  return (
    <>
      <SettingsRow
        label="Pocket TTS, English, Alba voice"
        description={
          speech.installing ? (
            <span role="status" className="tabular-nums">
              Downloading Pocket TTS… {downloaded} / {size}
            </span>
          ) : model?.installed ? (
            <span role="status">Installed. Needs no API key.</span>
          ) : (
            "Runs on this Mac. Needs no API key."
          )
        }
        control="fit"
      >
        {speech.installing ? (
          speech.canCancelDownload && (
            <Button variant="outline" size="sm" onClick={() => speech.cancelDownload()}>
              Cancel download
            </Button>
          )
        ) : model?.installed ? (
          <Button
            variant="outline"
            size="sm"
            disabled={speech.busy}
            onClick={() => void speech.removeLocalModel()}
          >
            Remove local model
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={speech.busy || !model?.supported || !model.engineAvailable}
            onClick={() => void speech.downloadLocalModel()}
          >
            Download Pocket TTS ({size})
          </Button>
        )}
      </SettingsRow>
      {model?.supported && !model.engineAvailable && (
        <Callout variant="error" className="m-3">
          Cake's bundled speech engine is missing. Reinstall or update Cake.
        </Callout>
      )}
      {model?.message && (
        <Callout variant="error" className="m-3">
          {model.message}
        </Callout>
      )}
    </>
  );
});
