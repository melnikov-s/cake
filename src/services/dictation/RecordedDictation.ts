import { Context, type Effect, type Stream } from "effect";
import type {
  AppendRecording,
  AppendedRecording,
  CloseRecording,
  FinishedRecording,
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
    /** Whoever watches may dictate soon, so the speech model loads and stays loaded meanwhile. */
    readonly observeAvailability: () => Stream.Stream<RecordedDictationAvailability>;
    readonly append: (
      input: AppendRecording,
    ) => Effect.Effect<AppendedRecording, RecordedDictationError>;
    /**
     * The words of the whole recording, or after a moment what is still missing. Asking again
     * continues to wait, and returns the same text once there is one.
     */
    readonly finish: (
      input: FinishRecording,
    ) => Effect.Effect<FinishedRecording, RecordedDictationError>;
    /** Forgets the audio and logs how the recording went. */
    readonly close: (input: CloseRecording) => Effect.Effect<void>;
  }
>()("cake/services/dictation/RecordedDictation") {}
