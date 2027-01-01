import { observer } from "r-state-tree/react";
import type { VoicePresenceStore } from "../stores/VoicePresenceStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { AudioLinesIcon } from "./ui/icons";

/** The user talks with this chat on another device, or forgot to end it there. */
export const VoiceElsewhereNotice = observer(function VoiceElsewhereNotice({
  presence,
  sessionId,
}: {
  presence: VoicePresenceStore;
  sessionId: string;
}) {
  const voice = presence.elsewhere(sessionId);
  if (!voice) return null;
  return (
    <Callout
      variant="info"
      className="mb-2 flex items-center py-1 pr-1 pl-2.5"
      role="status"
      aria-label="Voice mode on another device"
    >
      <span aria-hidden="true" className="shrink-0 text-accent">
        <AudioLinesIcon />
      </span>
      <span className="min-w-0 flex-1">Voice mode is on · {voice.device}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-6 shrink-0 px-2 font-normal touch:h-8 touch:px-3"
        aria-label="End voice mode"
        onClick={() => void presence.end(voice.id)}
      >
        End
      </Button>
    </Callout>
  );
});
