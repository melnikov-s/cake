import { Context, type Effect, type Stream } from "effect";
import type {
  SpeechOutputAudio,
  SpeechOutputError,
  SpeechOutputRequest,
  SpeechVoicesState,
} from "../../contracts/speech/speech-output-data";

/** Voices from integrations and the user's choice between them and Cake's default voice. */
export class SpeechVoices extends Context.Service<
  SpeechVoices,
  {
    readonly state: () => Effect.Effect<SpeechVoicesState>;
    readonly observeState: () => Stream.Stream<SpeechVoicesState>;
    /** Null returns to the default voice. */
    readonly select: (voice: string | null) => Effect.Effect<void, SpeechOutputError>;
    readonly download: (voice: string) => Effect.Effect<void, SpeechOutputError>;
    readonly remove: (voice: string) => Effect.Effect<void, SpeechOutputError>;
    readonly synthesize: (
      voice: string,
      request: SpeechOutputRequest,
      speed: number,
    ) => Stream.Stream<SpeechOutputAudio, SpeechOutputError>;
  }
>()("cake/services/speech/SpeechVoices") {}
