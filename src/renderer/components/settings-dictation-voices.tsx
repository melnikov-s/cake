import { SettingsChangeMark } from "./settings/settings-change-mark";
import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import type { DictationVoicesStore } from "../stores/DictationVoicesStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { Switch } from "./ui/switch";
import { HelpTip } from "./ui/help-tip";
import { IconButton } from "./ui/icon-button";
import { AudioLinesIcon, EditIcon, TrashIcon } from "./ui/icons";

type Props = { store: DictationVoicesStore };
const VoiceEditor = observer(function VoiceEditor({ store }: Props) {
  const draft = store.draft;
  if (!draft) return null;
  const state = store.recordingState;
  const idle = state === "idle" || state === "ready";
  const recording = store.editing === "record";
  const deleting = store.editing === "delete";
  return (
    <div className="grid gap-3 rounded-md bg-muted/50 p-3">
      {deleting ? (
        <p className="wrap-anywhere">Delete “{draft.name}” from this Mac?</p>
      ) : (
        <label className="grid gap-1 font-medium">
          Sample name
          <Input
            maxLength={80}
            value={draft.name}
            disabled={!idle || store.busy}
            onChange={(event) => {
              store.draft = { ...draft, name: event.target.value };
            }}
          />
        </label>
      )}
      {recording && (
        <>
          <p className="text-muted-foreground">
            Record one person with their permission for 2–8 seconds in a quiet room with the TV off.
            Use the voice and distance you want Cake to recognize.
          </p>
          <p className="text-sm leading-relaxed">
            “I left my blue jacket on the chair by the window.”
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {recording &&
          (idle ? (
            <Button
              size="sm"
              variant={state === "ready" ? "outline" : "default"}
              disabled={store.busy}
              onClick={() => void store.record()}
            >
              {state === "ready" ? "Re-record" : "Record sample"}
            </Button>
          ) : state === "opening" ? (
            <span role="status">Opening microphone…</span>
          ) : (
            <>
              <Button size="sm" variant="destructive" onClick={() => store.stop()}>
                Stop recording
              </Button>
              <span className="tabular-nums">{store.seconds.toFixed(1)} / 8 s</span>
            </>
          ))}
        {(!recording || state === "ready") && (
          <Button
            size="sm"
            variant={deleting ? "destructive" : "default"}
            disabled={store.busy || !draft.name.trim()}
            onClick={() => void store.save()}
          >
            {deleting ? "Delete" : store.busy ? "Saving…" : recording ? "Save sample" : "Save name"}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={store.busy} onClick={() => store.cancel()}>
          Cancel
        </Button>
      </div>
      {recording && (
        <p className="text-muted-foreground">
          Cake stores a voice profile on this Mac, not the recording. Whispers may still be missed.
        </p>
      )}
    </div>
  );
});

export const SettingsDictationVoices = observer(function SettingsDictationVoices({ store }: Props) {
  useEffect(() => {
    void store.refresh();
    return () => store.cancel();
  }, [store]);
  const selected = store.selected;
  const missing = selected?.filter((id) => !store.selectableIds.includes(id));
  const ready = store.status === "ready";
  return (
    <div
      id="setting-dictation-voices"
      className="scroll-mt-8 grid min-w-0 gap-2 px-3.5 py-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h4 className="font-medium">Allowed voices</h4>
          <HelpTip
            id="allowed-voices-help"
            subject="Allowed voices"
            text="Applies to dictation and voice mode on all your devices. Cake can miss short answers such as “yes”."
          />
          <SettingsChangeMark targetId="setting-dictation-voices" className="ml-1" />
        </div>
        <SegmentedControlGroup aria-label="Allowed voices" className="flex-wrap">
          {(["Everyone", "Only my voice", "Selected voices"] as const).map((mode) => (
            <SegmentedControlButton
              key={mode}
              size="sm"
              active={ready && store.mode === mode}
              disabled={!ready || store.busy || !!store.draft}
              onClick={() => {
                if (store.mode !== mode)
                  void store.select(
                    mode === "Everyone" ? null : mode === "Only my voice" ? ["me"] : [],
                  );
              }}
            >
              {mode}
            </SegmentedControlButton>
          ))}
        </SegmentedControlGroup>
      </div>
      {store.status === "loading" ? (
        <p role="status">Loading saved voices…</p>
      ) : store.status === "failed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="min-w-0 flex-1 wrap-anywhere text-destructive">
            Dictation and voice mode are paused. {store.error}
          </p>
          <Button size="sm" variant="outline" onClick={() => void store.refresh()}>
            Retry
          </Button>
        </div>
      ) : store.draft ? (
        <VoiceEditor store={store} />
      ) : (
        <>
          {store.busy && <p role="status">Saving allowed voices…</p>}
          {!store.voices.length && <p className="text-muted-foreground">No saved voice samples.</p>}
          {selected?.length === 0 && (
            <p role="status" className="text-muted-foreground">
              Dictation and voice mode are paused until you select a voice.
            </p>
          )}
          {!!missing?.length && (
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              {store.mode === "Only my voice" ? (
                "Add your first sample or mark a saved sample as yours to use dictation and voice mode."
              ) : (
                <>
                  Dictation and voice mode are paused. A selected voice is unavailable.
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={store.busy}
                    onClick={() =>
                      void store.select(selected?.filter((id) => !missing.includes(id)) ?? [])
                    }
                  >
                    Remove missing voices
                  </Button>
                </>
              )}
            </div>
          )}
          {(
            [
              ["My voice", store.personal],
              ["Other voices", store.others],
            ] as const
          ).map(([title, voices]) => {
            const mine = title === "My voice";
            if (!voices.length) return null;
            return (
              <div key={title} className="grid gap-1">
                <div className="flex items-center gap-2 font-medium">
                  {mine && (
                    <Switch
                      aria-label="Include my voice"
                      disabled={store.busy}
                      checked={selected?.includes("me") ?? false}
                      onCheckedChange={(checked) => void store.toggle("me", checked)}
                    />
                  )}
                  {title}
                </div>
                {voices.map((voice) => (
                  <div key={voice.id} className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {!mine && (
                      <Switch
                        aria-label={`Include ${voice.name}`}
                        disabled={store.busy}
                        checked={selected?.includes(voice.id) ?? false}
                        onCheckedChange={(checked) => void store.toggle(voice.id, checked)}
                      />
                    )}
                    <span className="min-w-16 flex-1 truncate" data-tooltip={voice.name}>
                      {voice.name}
                    </span>
                    {voice.id !== "me" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={store.busy}
                        onClick={() => void store.setPersonal(voice, !mine)}
                      >
                        {mine ? "Not mine" : "Mark as mine"}
                      </Button>
                    )}
                    <IconButton
                      tooltip="Rename"
                      ariaLabel={`Rename ${voice.name}`}
                      disabled={store.busy}
                      onClick={() => store.begin("rename", voice)}
                    >
                      <EditIcon />
                    </IconButton>
                    <IconButton
                      tooltip="Re-record"
                      ariaLabel={`Re-record ${voice.name}`}
                      disabled={store.busy}
                      onClick={() => store.begin("record", voice)}
                    >
                      <AudioLinesIcon />
                    </IconButton>
                    <IconButton
                      tooltip="Delete"
                      ariaLabel={`Delete ${voice.name}`}
                      disabled={store.busy}
                      onClick={() => store.begin("delete", voice)}
                    >
                      <TrashIcon />
                    </IconButton>
                  </div>
                ))}
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={store.busy} onClick={() => store.add()}>
              Add voice sample
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={store.busy}
              onClick={() => store.add(false)}
            >
              Add another person
            </Button>
          </div>
        </>
      )}
      {ready && store.error && (
        <p className="wrap-anywhere text-destructive" role="alert">
          {store.error}
        </p>
      )}
    </div>
  );
});
