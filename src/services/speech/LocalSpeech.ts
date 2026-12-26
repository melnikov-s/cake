import { Context, type Effect, type Stream } from "effect";
import type { LocalSpeechEngine, LocalSpeechState } from "../../contracts/speech/local-speech-data";
import type {
  SpeechOutputAudio,
  SpeechOutputError,
  SpeechOutputRequest,
} from "../../contracts/speech/speech-output-data";

/** Native main owns installation, selection and one warm, serial inference process.
 * Stream cancellation kills active inference; the next explicit request reloads the helper.
 */
export class LocalSpeech extends Context.Service<
  LocalSpeech,
  {
    readonly observeState: () => Stream.Stream<LocalSpeechState>;
    readonly getState: () => Effect.Effect<LocalSpeechState>;
    readonly select: (selected: boolean) => Effect.Effect<void, SpeechOutputError>;
    readonly setSpeed: (speed: number) => Effect.Effect<void, SpeechOutputError>;
    /** Downloads this Mac's best model. An older installed one keeps speaking until it loads. */
    readonly install: () => Effect.Effect<void, SpeechOutputError>;
    readonly remove: (engine: LocalSpeechEngine) => Effect.Effect<void, SpeechOutputError>;
    readonly synthesize: (
      request: SpeechOutputRequest,
    ) => Stream.Stream<SpeechOutputAudio, SpeechOutputError>;
  }
>()("cake/services/speech/LocalSpeech") {}
