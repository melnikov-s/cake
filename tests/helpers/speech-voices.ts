import { Effect, Layer, Stream } from "effect";
import { SpeechVoices } from "../../src/services/speech/SpeechVoices";

/** No voices besides Cake's own, which is what the user starts with. */
export const defaultVoiceOnly = Layer.succeed(
  SpeechVoices,
  SpeechVoices.of({
    state: () => Effect.succeed({ selected: null, voices: [] }),
    observeState: () => Stream.make({ selected: null, voices: [] }),
    select: () => Effect.void,
    download: () => Effect.void,
    remove: () => Effect.void,
    synthesize: () => Stream.empty,
  }),
);
