import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { useState } from "react";
import { observer } from "r-state-tree/react";
import type { DictationStore } from "../stores/DictationStore";
import type { CakePromptSettingsStore } from "../stores/CakePromptSettingsStore";
import type { SpeechCleanupSettingsStore } from "../stores/SpeechCleanupSettingsStore";
import { defaultCakePrompts } from "../../contracts/application/cake-prompt-defaults";
import { SettingsDictationVoices } from "./settings-dictation-voices";
import { SettingsDictationVocabulary } from "./settings-dictation-vocabulary";
import { SettingsPromptField } from "./settings/settings-prompt-field";
import { SettingsToggle } from "./settings/settings-toggle";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { ReloadIcon } from "./ui/icons";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Select } from "./ui/select";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";

export const SettingsDictationSection = observer(function SettingsDictationSection({
  store,
  prompts,
  cleanup,
}: {
  store: DictationStore;
  prompts: CakePromptSettingsStore;
  cleanup: SpeechCleanupSettingsStore;
}) {
  const state = store.state;
  const [testDraft, setTestDraft] = useState("");
  const [minimumDraft, setMinimumDraft] = useState<string>();
  const invalidMinimum =
    minimumDraft !== undefined &&
    (!minimumDraft.trim() ||
      !Number.isSafeInteger(Number(minimumDraft)) ||
      Number(minimumDraft) < 0);
  const installing = store.busy || state?.status === "installing";
  return (
    <>
      <SettingsSection titleId="dictation-title" title="Dictation">
        {state && !state.supported && (
          <Callout variant="warning">
            Dictation needs a Mac with Apple Silicon and macOS 14 or later.
          </Callout>
        )}
        {state?.supported && !state.engineAvailable && (
          <Callout variant="error">
            Cake's bundled speech engine is missing. Reinstall or update Cake.
          </Callout>
        )}
        {(store.error || state?.status === "error") && (
          <Callout variant="error">{store.error ?? state?.message}</Callout>
        )}
        <SettingsGroup>
          <SettingsToggle
            id="setting-dictation-enabled"
            label="Dictation mode"
            description="Speak messages, comments and answers for a model. Enter finishes and submits where supported."
            checked={store.enabled}
            disabled={
              installing ||
              (!store.enabled && (!state?.supported || !state.engineAvailable || !state.modelPath))
            }
            onChange={(enabled) => void store.setEnabled(enabled)}
          />
          <SettingsRow
            id="setting-dictation-microphone"
            controlId="dictation-microphone"
            label="Microphone"
          >
            {(field) => (
              <>
                <Select
                  {...field}
                  value={store.deviceId}
                  onChange={(event) => store.setDevice(event.target.value)}
                >
                  <option value="">System default</option>
                  {store.devices
                    .filter((device) => device.id && device.id !== "default")
                    .map((device) => (
                      <option key={device.id} value={device.id}>
                        {device.label}
                      </option>
                    ))}
                </Select>
                <IconButton
                  tooltip="Refresh microphones"
                  onClick={() => void store.refreshDevices()}
                >
                  <ReloadIcon />
                </IconButton>
              </>
            )}
          </SettingsRow>
          <SettingsRow
            label="Parakeet TDT 0.6B v2"
            description={
              state?.status === "installing" ? (
                <span className="flex items-center gap-2" role="status">
                  <LoadingSpinner label="Installing dictation" />
                  <span>
                    {state.message}
                    {state.totalBytes > 0 &&
                      ` ${Math.min(100, Math.floor((state.downloadedBytes / state.totalBytes) * 100))}%`}
                  </span>
                </span>
              ) : state?.modelPath ? (
                "English speech recognition on this Mac. Installed."
              ) : (
                "English speech recognition on this Mac. 464 MB download."
              )
            }
            control="fit"
          >
            {(!state?.modelPath ||
              state.modelPath !== state.managedModelPath ||
              state.status === "error") && (
              <Button
                size="sm"
                variant={state?.modelPath ? "outline" : "default"}
                disabled={!state?.supported || !state.engineAvailable || installing}
                onClick={() => void store.install()}
              >
                Download Parakeet model
              </Button>
            )}
            {store.installing && (
              <Button variant="outline" size="sm" onClick={() => store.cancelInstall()}>
                Cancel download
              </Button>
            )}
            {state?.modelPath && (
              <Button
                variant="outline"
                size="sm"
                disabled={installing}
                onClick={() => void store.remove()}
              >
                Remove Cake model data
              </Button>
            )}
          </SettingsRow>
          <SettingsRow
            controlId="dictation-model-path"
            label="Use an existing Core ML Parakeet model folder"
            description={
              state?.modelPath && (
                <>
                  In use: <code className="select-text">{state.modelPath}</code>
                </>
              )
            }
            help="The folder must contain the v2 .mlmodelc bundles and parakeet_vocab.json."
            control="wide"
          >
            {(field) => (
              <>
                <Input
                  {...field}
                  className="font-mono"
                  placeholder="/absolute/path/to/model"
                  value={store.modelPathDraft}
                  onChange={(event) => {
                    store.modelPathDraft = event.target.value;
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!state?.supported || installing || !store.modelPathDraft.trim()}
                  onClick={() => void store.useModelPath(store.modelPathDraft)}
                >
                  Use model folder
                </Button>
              </>
            )}
          </SettingsRow>
          <SettingsToggle
            id="setting-dictation-refocus"
            label="Prevent automatic refocusing while dictating"
            description="Cake leaves the focus where you put it while dictation is listening."
            checked={store.preventAutomaticRefocus}
            onChange={(prevent) => store.setPreventAutomaticRefocus(prevent)}
          />
          <SettingsRow controlId="dictation-sample" label="Try dictation" control="stacked">
            {(field) => (
              <Textarea
                dictation
                {...field}
                placeholder="Turn dictation on, click here, wait for the voice bars, then speak…"
                value={testDraft}
                onChange={(event) => setTestDraft(event.target.value)}
                rows={2}
              />
            )}
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection titleId="dictation-voices-title" title="Voices and vocabulary">
        <SettingsGroup>
          <SettingsDictationVoices store={store.voices} />
          <SettingsDictationVocabulary store={store} />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection titleId="dictation-cleanup-title" title="Text cleanup">
        <SettingsGroup>
          <SettingsRow
            id="setting-text-processing"
            controlId="text-processing-mode"
            label="Text processing"
            description="For dictation outside chat, voice mode and capture notes."
          >
            {(field) => (
              <Select
                {...field}
                value={store.textProcessingMode}
                onChange={(event) => {
                  const mode = event.target.value;
                  if (mode === "raw" || mode === "utility") store.setTextProcessingMode(mode);
                }}
              >
                <option value="raw">As recognized</option>
                <option value="utility">Cleaned up by the utility model</option>
              </Select>
            )}
          </SettingsRow>
          <SettingsRow
            id="setting-cleanup-minimum-characters"
            controlId="cleanup-minimum-characters"
            label="Minimum characters for speech cleanup"
            help="Spaces count. Chat prompts are not affected."
            description="Shorter speech stays as recognized. 0 cleans up everything."
            error={invalidMinimum && "Enter a nonnegative whole number."}
          >
            {(field) => (
              <Input
                {...field}
                type="number"
                min={0}
                max={Number.MAX_SAFE_INTEGER}
                step={1}
                value={minimumDraft ?? cleanup.minimumCharacters}
                onChange={(event) => {
                  const value = event.target.value;
                  setMinimumDraft(value);
                  if (value.trim() && event.target.validity.valid)
                    void cleanup.setMinimumCharacters(event.target.valueAsNumber);
                }}
                onBlur={() => setMinimumDraft(undefined)}
              />
            )}
          </SettingsRow>
          {store.textProcessingMode === "utility" && prompts.prompts && (
            <SettingsPromptField
              id="setting-prompt-dictation-cleanup"
              label="Utility cleanup prompt"
              help="Chat prompts have their own instructions, under Instructions & prompts."
              value={prompts.prompts.dictationCleanup ?? ""}
              defaultValue={defaultCakePrompts().dictationCleanup}
              onApply={(value) => void prompts.update("dictationCleanup", value)}
            />
          )}
        </SettingsGroup>
      </SettingsSection>
    </>
  );
});
