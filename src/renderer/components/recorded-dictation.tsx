import type { ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { RecordingTarget } from "../dictation/recording-target";
import type { RecordedDictationStore } from "../stores/RecordedDictationStore";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { CheckIcon, CloseIcon, MicrophoneIcon, SendIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";

const formatRecorded = (milliseconds: number) => {
  const seconds = Math.floor(milliseconds / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** A field that keeps its focus would keep the phone's keyboard open over the chat. */
const closeKeyboard = () => {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused.matches("textarea, input, [contenteditable]"))
    focused.blur();
};

/** Starts a recording for one text field, or leads to the field that is being dictated into. */
export const RecordingButton = observer(function RecordingButton({
  dictation,
  targetId,
  target,
  onOpenRecording,
}: {
  dictation: RecordedDictationStore;
  targetId: string;
  target(): RecordingTarget;
  onOpenRecording(targetId: string): void;
}) {
  const elsewhere = dictation.targetId;
  if (elsewhere !== undefined && elsewhere !== targetId)
    return (
      <IconButton
        className="text-destructive"
        tooltip="Go to the chat you are dictating in"
        onClick={() => onOpenRecording(elsewhere)}
      >
        <MicrophoneIcon />
      </IconButton>
    );
  return (
    <IconButton
      tooltip="Dictate"
      onClick={() => {
        closeKeyboard();
        dictation.start(target());
      }}
    >
      <MicrophoneIcon />
    </IconButton>
  );
});

const Waveform = observer(function Waveform({ dictation }: { dictation: RecordedDictationStore }) {
  return (
    <div
      aria-hidden="true"
      data-slot="recording-waveform"
      className="flex h-6 min-w-0 flex-1 items-center justify-end gap-0.5 overflow-hidden text-foreground"
    >
      {dictation.levels.map((level, index) => (
        <span
          key={index}
          className="w-0.5 shrink-0 rounded-full bg-current"
          style={{ height: `${Math.round(12 + level * 88)}%` }}
        />
      ))}
    </div>
  );
});

const waitingLabel = {
  connection: "Waiting for the connection…",
  mac: "Waiting for your Mac…",
  model: "Loading the speech model…",
  words: "Transcribing…",
};

/** Takes the place of a composer's controls while its field is being dictated into. */
export const RecordingBar = observer(function RecordingBar({
  dictation,
}: {
  dictation: RecordedDictationStore;
}) {
  const { phase } = dictation;
  const open = phase === "starting" || phase === "recording" || phase === "paused";
  return (
    <div
      role="group"
      aria-label="Dictation"
      data-slot="recording-bar"
      data-phase={phase}
      className="flex w-full min-w-0 items-center gap-1"
    >
      <IconButton
        tooltip={phase === "failed" ? "Discard recording" : "Cancel dictation"}
        onClick={() => dictation.cancel()}
      >
        <CloseIcon size={16} />
      </IconButton>
      {phase === "recording" ? (
        <Waveform dictation={dictation} />
      ) : (
        <div
          className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground"
          role="status"
        >
          {phase === "transcribing" && (
            <>
              <LoadingSpinner label="Transcribing" />
              <span className="truncate">{waitingLabel[dictation.waitingFor ?? "words"]}</span>
            </>
          )}
          {phase === "starting" && "Starting…"}
          {phase === "paused" && !dictation.canResume && "Paused"}
          {phase === "paused" && dictation.canResume && (
            <Button size="sm" variant="outline" onClick={() => dictation.resume()}>
              Resume
            </Button>
          )}
          {phase === "failed" && (
            <Button size="sm" variant="outline" onClick={() => dictation.retry()}>
              Try again
            </Button>
          )}
        </div>
      )}
      <span
        role="timer"
        aria-label="Recorded"
        className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground"
      >
        {formatRecorded(dictation.recordedMs)}
      </span>
      {open && (
        <>
          <IconButton
            tooltip="Add text to message"
            className="text-foreground"
            disabled={!dictation.canFinish}
            onClick={() => dictation.done()}
          >
            <CheckIcon />
          </IconButton>
          <IconButton
            tooltip="Transcribe and send"
            className="rounded-full bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground hover:brightness-110"
            disabled={!dictation.canFinish}
            onClick={() => dictation.send()}
          >
            <SendIcon />
          </IconButton>
        </>
      )}
    </div>
  );
});

function Notice({ alert, children }: { alert?: boolean; children: ReactNode }) {
  return (
    <div
      role={alert ? "alert" : "status"}
      data-slot="recording-notice"
      className={cn(
        "flex items-center gap-2 px-2 pb-2 text-xs",
        alert ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}

/** What happened to a field's recording, above the field. */
export const RecordingNotice = observer(function RecordingNotice({
  dictation,
  targetId,
}: {
  dictation: RecordedDictationStore;
  targetId: string;
}) {
  if (dictation.targetId === targetId) {
    if (dictation.problem)
      return <Notice alert={dictation.phase === "failed"}>{dictation.problem}</Notice>;
    if (dictation.waitingFor === "model")
      return <Notice>Your Mac can take a minute for this. Your recording is kept.</Notice>;
    if (dictation.phase === "recording" && !dictation.connected)
      return <Notice>Not connected. Still recording on this device.</Notice>;
    return null;
  }
  const message = dictation.noticeFor(targetId);
  if (!message) return null;
  return (
    <Notice>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
      <IconButton tooltip="Dismiss" onClick={() => dictation.dismissNotice()}>
        <CloseIcon size={14} />
      </IconButton>
    </Notice>
  );
});
