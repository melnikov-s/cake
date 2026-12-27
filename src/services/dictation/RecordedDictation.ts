import { Context, type Effect, type Stream } from "effect";
import type {
  AppendRecording,
  AppendedRecording,
  CloseRecording,
  FinishRecording,
  RecordedDictationAvailability,
  RecordedDictationError,
} from "../../contracts/dictation/recorded-dictation";

/**
 * Transcribes recordings that arrive in parts from the browser app. It has its own speech
 * process, so desktop dictation and voice mode never share state with it. Audio stays in memory.
 */
export class RecordedDictation extends Context.Service<
  RecordedDictation,
  {
    readonly observeAvailability: () => Stream.Stream<RecordedDictationAvailability>;
    readonly append: (
      input: AppendRecording,
    ) => Effect.Effect<AppendedRecording, RecordedDictationError>;
    /** Waits for the words of everything appended. Asking again returns the same text. */
    readonly finish: (
      input: FinishRecording,
    ) => Effect.Effect<{ readonly text: string }, RecordedDictationError>;
    /** Forgets the audio and logs how the recording went. */
    readonly close: (input: CloseRecording) => Effect.Effect<void>;
  }
>()("cake/services/dictation/RecordedDictation") {}
