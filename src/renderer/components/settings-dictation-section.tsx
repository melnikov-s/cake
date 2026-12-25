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
    <SettingsSection titleId="dictation-title" title="Voice input">
      {state && !state.supported && (
        <Callout variant="warning">Parakeet requires Apple Silicon and macOS 14 or later.</Callout>
      )}
      {state?.supported && !state.engineAvailable && (
        <Callout variant="error">
          Cake's bundled speech engine is missing. Reinstall or update Cake.
        </Callout>
      )}
      <SettingsGroup>
        <SettingsToggle
          label="Dictation mode"
          description="Speak into focused writing fields. Enter finishes and submits where supported."
          checked={store.enabled}
          disabled={
            installing ||
            (!store.enabled && (!state?.supported || !state.engineAvailable || !state.modelPath))
          }
          onChange={(enabled) => void store.setEnabled(enabled)}
        />
        <SettingsToggle
          id="setting-dictation-refocus"
          label="Prevent automatic refocusing while dictating"
          description="Keep input focus manual while dictation is enabled and unmuted."
          checked={store.preventAutomaticRefocus}
          onChange={(prevent) => store.setPreventAutomaticRefocus(prevent)}
        />
        <SettingsRow
          id="setting-text-processing"
          controlId="text-processing-mode"
          label="Text processing"
          description="Utility mode cleans up speech in other dictation fields, Conversation Mode, and capture notes."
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
              <option value="raw">Recognition · local live revisions</option>
              <option value="utility">Utility model · customizable cleanup</option>
            </Select>
          )}
        </SettingsRow>
        <SettingsRow
          id="setting-cleanup-minimum-characters"
          controlId="cleanup-minimum-characters"
          label="Minimum characters for speech cleanup"
          description="Shorter speech stays as recognized. Spaces count, and 0 cleans up everything. Chat prompts are not affected."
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
            description="Instructions for speech cleanup. Chat prompts use separate instructions."
            value={prompts.prompts.dictationCleanup ?? ""}
            defaultValue={defaultCakePrompts().dictationCleanup}
            onApply={(value) => void prompts.update("dictationCleanup", value)}
          />
        )}
        <SettingsRow
          controlId="dictation-microphone"
          label="Microphone"
          description="Audio input device for dictation and voice mode."
          control="wide"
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
              <Button variant="outline" size="sm" onClick={() => void store.refreshDevices()}>
                Refresh microphones
              </Button>
            </>
          )}
        </SettingsRow>
        <SettingsDictationVoices store={store.voices} />
        <SettingsDictationVocabulary store={store} />
        <div className="grid gap-1.5 px-3.5 py-2.5">
          <Textarea
            dictation
            aria-label="Try dictation"
            className="min-h-16 text-xs"
            placeholder="Enable dictation, focus here, wait for the voice bars, then speak…"
            value={testDraft}
            onChange={(event) => setTestDraft(event.target.value)}
            rows={2}
          />
        </div>
        <SettingsRow
          label="Parakeet TDT 0.6B v2 · Core ML"
          description={
            state?.modelPath ? `Installed: ${state.modelPath}` : "464 MB local English model"
          }
          control="fit"
        >
          <Button
            size="sm"
            disabled={
              !state?.supported ||
              !state.engineAvailable ||
              installing ||
              (state.modelPath === state.managedModelPath && state.status !== "error")
            }
            onClick={() => void store.install()}
          >
            Download Parakeet model
          </Button>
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
        {state?.status === "installing" && (
          <div className="flex items-center gap-2 px-3.5 py-2 text-xs" role="status">
            <LoadingSpinner label="Installing dictation" />
            {state.message}
            {state.totalBytes > 0 &&
              ` ${Math.min(100, Math.floor((state.downloadedBytes / state.totalBytes) * 100))}%`}
          </div>
        )}
        <SettingsRow
          controlId="dictation-model-path"
          label="Use an existing Core ML Parakeet model folder"
          description="Directory containing v2 .mlmodelc bundles and parakeet_vocab.json."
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
      </SettingsGroup>
      {(store.error || state?.status === "error") && (
        <Callout variant="error">{store.error ?? state?.message}</Callout>
      )}
    </SettingsSection>
  );
});
