import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { observer, useOptionalStore } from "r-state-tree/react";
import type { TutorOralExam } from "../../../contracts/tutor/tutor-checkpoint";
import type { WidgetSpeech, WidgetSpeechState } from "../../speech/widget-speech";
import { DictationStore } from "../../stores/DictationStore";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

interface TutorOralDefenseProps {
  prompt: NonNullable<TutorOralExam["prompt"]>;
  disabled: boolean;
  speech?: WidgetSpeech;
  autoPlaySpeech?: boolean;
  onSubmit(answer: string): Promise<boolean>;
}

/** The native Textarea adapter paints provisional text and seals recognition before admission. */
export const TutorOralDefense = observer(function TutorOralDefense({
  prompt,
  disabled,
  speech,
  autoPlaySpeech,
  onSubmit,
}: TutorOralDefenseProps) {
  const owner = useId();
  const dictation = useOptionalStore(DictationStore);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusOnVoiceChange = useRef(false);
  const submitting = useRef(false);
  const mounted = useRef(false);
  const [answer, setAnswer] = useState("");
  const [voice, setVoice] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [speechState, setSpeechState] = useState<WidgetSpeechState>();
  const playbackId = String(prompt.revision);
  const canReplay = Boolean(speech && autoPlaySpeech);
  const listening = Boolean(voice && dictation?.enabled);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!speech || !autoPlaySpeech) return;
    speech.speak(owner, { id: playbackId, text: prompt.text }, setSpeechState);
    return () => speech.release(owner);
  }, [autoPlaySpeech, owner, playbackId, prompt.text, speech]);
  useLayoutEffect(() => {
    if (!focusOnVoiceChange.current) return;
    focusOnVoiceChange.current = false;
    input.current?.focus();
  }, [voice, listening]);

  function typeAnswer() {
    if (voice) {
      focusOnVoiceChange.current = true;
      setVoice(false);
    } else input.current?.focus();
  }

  function startSpeaking() {
    if (!dictation) return;
    // Explicit push-to-speak always yields the floor before the mic is armed.
    speech?.stop(owner);
    if (!dictation.enabled) void dictation.setEnabled(true);
    focusOnVoiceChange.current = true;
    setVoice(true);
  }

  async function submit() {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setFinishing(true);
    try {
      speech?.stop(owner);
      const ticket = await dictation?.prepareSubmission(owner);
      if (ticket && !ticket.ready) return;
      const value = input.current?.value.trim() ?? "";
      if (!mounted.current || !value || value.length > 4000) {
        dictation?.completeSubmission(ticket, false);
        return;
      }
      // Stop capture before sending; failure keeps the text in this field for retry.
      dictation?.completeSubmission(ticket, true);
      setVoice(false);
      await onSubmit(value);
    } finally {
      submitting.current = false;
      if (mounted.current) setFinishing(false);
    }
  }

  const reading = speechState?.status === "playing" || speechState?.status === "loading";
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Examiner prompt</h2>
        {canReplay && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={listening}
            onClick={() => {
              if (reading) speech?.stop(owner);
              else speech?.speak(owner, { id: playbackId, text: prompt.text }, setSpeechState);
            }}
          >
            {reading ? "Stop playback" : "Replay prompt"}
          </Button>
        )}
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{prompt.text}</p>
      {canReplay && speechState?.status === "error" && (
        <p role="status" className="text-xs text-muted-foreground">
          Could not speak the prompt: {speechState.error}
        </p>
      )}
      <Textarea
        ref={input}
        aria-label="Your defense"
        value={answer}
        dictation={listening}
        disabled={disabled}
        data-dictation-submission-owner={owner}
        maxLength={4000}
        rows={4}
        onChange={(event) => setAnswer(event.currentTarget.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        {dictation && !voice && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || finishing}
            onClick={startSpeaking}
          >
            {dictation.enabled ? "Start Speaking" : "Enable Dictation"}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled || finishing}
          onClick={typeAnswer}
        >
          Type Answer Instead
        </Button>
        <Button
          type="submit"
          size="sm"
          className="ml-auto"
          disabled={disabled || finishing || (!answer.trim() && !listening)}
        >
          Send defense
        </Button>
      </div>
      {listening && dictation?.muted && (
        <p role="status" className="text-xs text-muted-foreground">
          Dictation is muted. Unmute it in the answer field or type your defense.
        </p>
      )}
      {listening && dictation?.phase === "error" && (
        <p role="status" className="text-xs text-muted-foreground">
          {dictation.label}. Retry in the answer field or type your defense.
        </p>
      )}
    </form>
  );
});
