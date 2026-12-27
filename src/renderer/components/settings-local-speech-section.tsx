import { observer } from "r-state-tree/react";
import type { ReactNode } from "react";
import {
  localSpeechEngines,
  type LocalSpeechEngine,
} from "../../contracts/speech/local-speech-data";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { SettingsRow } from "./settings/settings-row";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;
const label = (engine: LocalSpeechEngine) =>
  `${localSpeechEngines[engine].name}, English, ${localSpeechEngines[engine].voice.name} voice`;

export const SettingsLocalSpeechSection = observer(function SettingsLocalSpeechSection({
  speech,
}: {
  speech: SpeechSettingsStore;
}) {
  const state = speech.localModel;
  const preferred = speech.preferredModel;
  if (!state) return null;
  if (!preferred)
    return (
      <SettingsRow
        label="Voice"
        description="This computer cannot speak. Cake's voices need Apple Silicon and macOS 14 or later."
      />
    );
  const { name } = localSpeechEngines[preferred.engine];
  const older = speech.olderModels;
  const standIn = !preferred.installed && older[0];
  const status = (children: ReactNode) => (
    <span role="status" className="tabular-nums">
      {children}
    </span>
  );
  return (
    <>
      <SettingsRow
        label={label(preferred.engine)}
        description={
          speech.installing
            ? status(
                state.downloadedBytes < preferred.totalBytes
                  ? `Downloading ${name}… ${(state.downloadedBytes / 1_000_000).toFixed(1)} / ${megabytes(preferred.totalBytes)}`
                  : `Starting ${name} for the first time…`,
              )
            : preferred.installed
              ? status("Installed. Runs on this Mac.")
              : standIn
                ? `Cake's new voice. ${localSpeechEngines[standIn.engine].name} speaks until you download it.`
                : "Runs on this Mac once downloaded."
        }
        control="fit"
      >
        {speech.installing ? (
          speech.canCancelDownload && (
            <Button variant="outline" size="sm" onClick={() => speech.cancelDownload()}>
              Cancel download
            </Button>
          )
        ) : preferred.installed ? (
          <Button
            variant="outline"
            size="sm"
            disabled={speech.busy}
            onClick={() => void speech.removeLocalModel(preferred.engine)}
          >
            Remove {name}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={speech.busy || !state.engineAvailable}
            onClick={() => void speech.downloadLocalModel()}
          >
            Download {name} ({megabytes(preferred.totalBytes)})
          </Button>
        )}
      </SettingsRow>
      {older.map(({ engine, totalBytes }) => (
        <SettingsRow
          key={engine}
          label={label(engine)}
          description={
            preferred.installed ? `No longer used. ${name} speaks instead.` : "Speaks for now."
          }
          control="fit"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={speech.busy || speech.installing}
            onClick={() => void speech.removeLocalModel(engine)}
          >
            Remove {localSpeechEngines[engine].name} ({megabytes(totalBytes)})
          </Button>
        </SettingsRow>
      ))}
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
