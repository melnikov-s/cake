import { Context, type Effect, type Stream } from "effect";
import type { TimedTranscript } from "../../contracts/dictation/dictation-data";
import type {
  RecordedDictationAvailability,
  RecordedDictationError,
} from "../../contracts/dictation/recorded-dictation";
import type {
  SpeechOutputAudio,
  SpeechOutputError,
} from "../../contracts/speech/speech-output-data";
import type {
  ListenAnswer,
  ListenInput,
  RecognizeInput,
  SharedVoiceSettings,
  VoiceModeSettings,
} from "../../contracts/speech/voice-mode-data";

/**
 * Voice mode and recordings of the browser app: hears and speaks for a device that has only a
 * microphone and a speaker. Sound stays in memory, a minute at most. The rules of a conversation
 * are the page's, as in a desktop window.
 */
export class VoiceMode extends Context.Service<
  VoiceMode,
  {
    readonly observeAvailability: () => Stream.Stream<RecordedDictationAvailability>;
    /** What a desktop window last told, so that every device follows the same settings. */
    readonly observeSettings: () => Stream.Stream<VoiceModeSettings | undefined>;
    readonly setSettings: (settings: SharedVoiceSettings) => Effect.Effect<void>;
    readonly listen: (input: ListenInput) => Effect.Effect<ListenAnswer, RecordedDictationError>;
    readonly recognize: (
      input: RecognizeInput,
    ) => Effect.Effect<TimedTranscript, RecordedDictationError>;
    /** The sound of one phrase. A page that lost its connection continues where it was. */
    readonly speak: (
      input: { readonly id: string; readonly from: number },
      synthesize: Stream.Stream<SpeechOutputAudio, SpeechOutputError>,
    ) => Stream.Stream<SpeechOutputAudio, SpeechOutputError>;
  }
>()("cake/services/voice-mode/VoiceMode") {}
