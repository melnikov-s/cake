import { useId, useState } from "react";
import { observer } from "r-state-tree/react";
import type { SpeechSettingsStore } from "../stores/SpeechSettingsStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { CheckIcon, ChevronDownIcon, PlayIcon, StopIcon } from "./ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/** Chooses who speaks. Every voice has a button that plays an example first. */
export const VoicePicker = observer(function VoicePicker({
  speech,
  field,
}: {
  speech: SpeechSettingsStore;
  /** From the SettingsRow. */
  field: { readonly id: string };
}) {
  const [open, setOpen] = useState(false);
  const headingId = useId();
  const groups = speech.voiceGroups;
  const chosen = groups
    .flatMap(({ voices }) => voices)
    .find((candidate) => candidate.id === speech.voiceId);
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) speech.stopPreview();
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger
        {...field}
        variant="outline"
        className="w-full justify-between"
        disabled={speech.busy || speech.installing}
      >
        <span className="truncate">{chosen?.name ?? "Unavailable voice"}</span>
        <ChevronDownIcon />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Voices"
        initialFocusSelector='[aria-pressed="true"]'
        className="max-h-[36rem] w-[32rem] p-1.5 pt-0"
      >
        {groups.map((group, index) => (
          <section key={group.name} aria-labelledby={`${headingId}-${index}`}>
            <h3
              id={`${headingId}-${index}`}
              className="sticky top-0 z-10 bg-popover px-2 pb-1 pt-2.5 text-xs font-medium text-muted-foreground"
            >
              {group.name}
            </h3>
            <ul>
              {group.voices.map((voice) => {
                const { id, name, description, ready } = voice;
                const playing = speech.previewing === id;
                return (
                  <li key={id} className="flex items-center gap-1">
                    <IconButton
                      tooltip={
                        playing
                          ? "Stop"
                          : ready
                            ? `Listen to ${name}`
                            : `Download the voice model to listen to ${name}`
                      }
                      disabled={!ready}
                      onClick={() =>
                        playing ? speech.stopPreview() : void speech.previewVoice(voice)
                      }
                    >
                      {playing ? <StopIcon /> : <PlayIcon />}
                    </IconButton>
                    <Button
                      variant="ghost"
                      aria-pressed={id === speech.voiceId}
                      className="min-w-0 flex-1 justify-start gap-2 text-left"
                      onClick={() => {
                        change(false);
                        void speech.selectVoice(id);
                      }}
                    >
                      <span className="w-44 shrink-0 truncate text-foreground">{name}</span>
                      <span className="min-w-0 flex-1 truncate font-normal text-muted-foreground">
                        {description}
                      </span>
                      {id === speech.voiceId && <CheckIcon />}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </PopoverContent>
    </Popover>
  );
});
