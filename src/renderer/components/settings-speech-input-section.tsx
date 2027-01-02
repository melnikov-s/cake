import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { useState } from "react";
import { SettingsDictationDiscardFilters } from "./settings-dictation-discard-filters";
import { observer } from "r-state-tree/react";
import type { SpeechInputSettingsStore } from "../stores/SpeechInputSettingsStore";
import { speechInputControls, formatSpeechInputSetting } from "../../utils/speech-input-settings";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { SettingSlider } from "./ui/setting-slider";
import { SettingsToggle } from "./settings/settings-toggle";
import { Switch } from "./ui/switch";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const isAdvanced = (targetId: string | undefined) =>
  targetId === "setting-voice-interruptions" ||
  targetId === "setting-voice-short-commands" ||
  speechInputControls.slice(1).some(({ key }) => targetId === `setting-voice-${key}`);

export const SettingsSpeechInputSection = observer(function SettingsSpeechInputSection({
  store,
  shownTarget,
}: {
  store: SpeechInputSettingsStore;
  /** The setting that a search or the helper opened. */
  shownTarget?: string;
}) {
  const [target, setTarget] = useState(shownTarget);
  const [open, setOpen] = useState(isAdvanced(shownTarget));
  if (target !== shownTarget) {
    setTarget(shownTarget);
    if (isAdvanced(shownTarget)) setOpen(true);
  }
  const values = store.values;
  const sensitivity = speechInputControls[0];
  return (
    <SettingsSection titleId="speech-input-settings-title" title="Speech input">
      <SettingsGroup>
        <SettingSlider
          id={`voice-${sensitivity.key}`}
          label={sensitivity.label}
          description={sensitivity.description}
          scopeLabel={sensitivity.scope}
          min={sensitivity.min}
          max={sensitivity.max}
          step={sensitivity.step}
          value={values.speechStartThreshold}
          valueText={formatSpeechInputSetting(sensitivity.key, values.speechStartThreshold)}
          minLabel="More sensitive"
          maxLabel="Reject more noise"
          onValueChange={(value) => store.setNumber(sensitivity.key, value)}
        />
        <SettingsToggle
          id="setting-dictation-voice-submit"
          label="Submit message by voice"
          checked={values.dictationVoiceSend}
          onChange={(enabled) => store.setDictationVoiceSend(enabled)}
        />
        {values.dictationVoiceSend && (
          <SettingsRow
            id="setting-dictation-submit-phrase"
            controlId="dictation-send-phrase"
            label="Submit phrase"
            description="Pause for 1.5 seconds, then say only this phrase."
          >
            {(field) => (
              <Input
                {...field}
                value={values.dictationSendPhrase}
                onChange={(event) => store.setDictationSendPhrase(event.target.value)}
              />
            )}
          </SettingsRow>
        )}
        <SettingsDictationDiscardFilters store={store} />
        <DisclosureTrigger
          id="advanced-voice-title"
          title="Advanced speech input"
          open={open}
          className="px-3.5 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          aria-controls="advanced-voice-settings"
          onClick={() => setOpen(!open)}
        />
        {open && (
          <div
            id="advanced-voice-settings"
            role="region"
            aria-labelledby="advanced-voice-title"
            className="min-w-0 divide-y divide-border/60"
          >
            {(["Detection", "Automatic send", "Interruptions"] as const).map((group) => (
              <div key={group} className="min-w-0">
                <h4 className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3.5 pt-3 pb-1 text-xs font-semibold text-foreground">
                  {group}
                  <span className="text-xs font-normal text-muted-foreground">
                    {group === "Detection" ? "Dictation and voice mode" : "Voice mode only"}
                  </span>
                </h4>
                <div className="divide-y divide-border/60">
                  {group === "Interruptions" && (
                    <SettingsToggle
                      id="setting-voice-interruptions"
                      label="Let speech interrupt answers"
                      description="When off, Cake keeps what you say while the agent works or speaks, and sends it when it’s your turn. Send stops the answer and sends at once."
                      checked={values.interruptions}
                      onChange={(enabled) => store.setInterruptions(enabled)}
                    />
                  )}
                  {speechInputControls
                    .filter(
                      (control) =>
                        control.group === group &&
                        control.key !== sensitivity.key &&
                        (group !== "Interruptions" || values.interruptions),
                    )
                    .map((control) => {
                      const max =
                        control.key === "speechContinueThreshold"
                          ? values.speechStartThreshold
                          : control.key === "countdownDelaySeconds"
                            ? Math.min(control.max, values.sendPauseSeconds - 0.25)
                            : control.max;
                      return (
                        <SettingSlider
                          key={control.key}
                          id={`voice-${control.key}`}
                          label={control.label}
                          description={control.description}
                          scopeLabel={control.scope}
                          min={control.min}
                          max={max}
                          step={control.step}
                          value={values[control.key]}
                          valueText={formatSpeechInputSetting(control.key, values[control.key])}
                          onValueChange={(value) => store.setNumber(control.key, value)}
                        />
                      );
                    })}
                  {group === "Interruptions" && values.interruptions && (
                    <SettingsRow
                      id="setting-voice-short-commands"
                      controlId="voice-short-commands"
                      label="Allow short interruption commands"
                      description={
                        <>
                          <span className="sr-only">Voice mode only. </span> “Stop,” “wait,” “please
                          stop” and “please wait” interrupt immediately.
                        </>
                      }
                      control="fit"
                    >
                      {(field) => (
                        <Switch
                          {...field}
                          aria-label="Allow short interruption commands"
                          checked={values.shortCommands}
                          onCheckedChange={(enabled) => store.setShortCommands(enabled)}
                        />
                      )}
                    </SettingsRow>
                  )}
                </div>
              </div>
            ))}
            <div className="px-3.5 py-3">
              <Button variant="outline" size="sm" onClick={() => store.reset()}>
                Reset speech input settings
              </Button>
            </div>
          </div>
        )}
      </SettingsGroup>
    </SettingsSection>
  );
});
