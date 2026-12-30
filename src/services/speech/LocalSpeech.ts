import { Context, type Effect, type Stream } from "effect";
import type { LocalSpeechState } from "../../contracts/speech/local-speech-data";
import type {
  SpeechOutputAudio,
  SpeechOutputError,
  SpeechOutputRequest,
} from "../../contracts/speech/speech-output-data";

/** Native main owns installation, voice, speed and one warm, serial inference process.
 * Stream cancellation kills active inference; the next explicit request reloads the helper.
 */
export class LocalSpeech extends Context.Service<
  LocalSpeech,
  {
    readonly state: () => Effect.Effect<LocalSpeechState>;
    readonly observeState: () => Stream.Stream<LocalSpeechState>;
    readonly setSpeed: (speed: number) => Effect.Effect<void, SpeechOutputError>;
    /** One of the state's `voices`, or null for the default one. The next phrase uses it. */
    readonly selectVoice: (voice: string | null) => Effect.Effect<void, SpeechOutputError>;
    /** Downloads this Mac's model and the chosen voice. */
    readonly install: () => Effect.Effect<void, SpeechOutputError>;
    readonly remove: () => Effect.Effect<void, SpeechOutputError>;
    readonly removeOldDownloads: () => Effect.Effect<void, SpeechOutputError>;
    readonly synthesize: (
      request: SpeechOutputRequest,
    ) => Stream.Stream<SpeechOutputAudio, SpeechOutputError>;
  }
>()("cake/services/speech/LocalSpeech") {}
