import { Effect, Stream } from "effect";
import { ElevenLabsSpeech } from "../../services/speech/ElevenLabsSpeech";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import {
  localSpeechEngines,
  speakingEngine,
  type LocalSpeechState,
  type SpeechOutputProvider,
} from "../../contracts/speech/local-speech-data";
import {
  SpeechOutputError,
  type SpeechOutputRequest,
  type SpeechOutputSettings,
} from "../../contracts/speech/speech-output-data";

/** What speaks now, or what will after a download. Settings copied to a computer without local
 * speech still name a voice: they must not start using the billed cloud provider instead. */
const localVoice = (state: LocalSpeechState) =>
  localSpeechEngines[speakingEngine(state) ?? state.models[0]?.engine ?? "pocket-tts"];

/** Native settings observation joins the two concrete providers, without copying credentials or
 * persisting a second projection. Selecting local never calls ElevenLabs synthesis/voice APIs.
 */
export const observeSettings = () =>
  Stream.unwrap(
    Effect.gen(function* () {
      const cloud = yield* ElevenLabsSpeech;
      const local = yield* LocalSpeech;
      return Stream.zipLatestWith(
        cloud.observeSettings(),
        local.observeState(),
        (cloudSettings, localModel): SpeechOutputSettings => {
          if (localModel.selected) {
            const local = localVoice(localModel);
            return {
              ...cloudSettings,
              provider: "local",
              modelId: local.modelId,
              voiceId: local.voice.id,
              voices: [local.voice],
              speed: localModel.speed,
              localModel,
            };
          }
          return { ...cloudSettings, provider: "elevenlabs", localModel };
        },
      );
    }),
  );

export const setProvider = Effect.fn("speechOutput.setProvider")(function* (
  provider: SpeechOutputProvider,
) {
  const local = yield* LocalSpeech;
  yield* local.select(provider === "local");
});
export const setVoice = Effect.fn("speechOutput.setVoice")(function* (voiceId: string) {
  const local = yield* LocalSpeech;
  const state = yield* local.getState();
  if (state.selected) {
    const current = localVoice(state);
    if (voiceId !== current.voice.id)
      return yield* new SpeechOutputError({
        kind: "not-configured",
        message: `${current.name} has one voice, ${current.voice.name}.`,
      });
    return;
  }
  const cloud = yield* ElevenLabsSpeech;
  yield* cloud.setVoice(voiceId);
});
export const setSpeed = Effect.fn("speechOutput.setSpeed")(function* (speed: number) {
  const local = yield* LocalSpeech;
  if ((yield* local.getState()).selected) return yield* local.setSpeed(speed);
  const cloud = yield* ElevenLabsSpeech;
  yield* cloud.setSpeed(speed);
});
export const listVoices = Effect.fn("speechOutput.listVoices")(function* () {
  const local = yield* LocalSpeech;
  const state = yield* local.getState();
  if (state.selected) return [localVoice(state).voice];
  const cloud = yield* ElevenLabsSpeech;
  return yield* cloud.listVoices();
});
export const synthesize = (request: SpeechOutputRequest) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      if ((yield* local.getState()).selected) return local.synthesize(request);
      const cloud = yield* ElevenLabsSpeech;
      return cloud.synthesize(request);
    }),
  );
