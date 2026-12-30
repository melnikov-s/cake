import { Effect, Stream } from "effect";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import { SpeechVoices } from "../../services/speech/SpeechVoices";
import {
  localSpeechEngines,
  type LocalSpeechState,
} from "../../contracts/speech/local-speech-data";
import type {
  SpeechOutputRequest,
  SpeechOutputSettings,
  SpeechVoicesState,
} from "../../contracts/speech/speech-output-data";

const settings = (
  localModel: LocalSpeechState,
  voices: SpeechVoicesState,
): SpeechOutputSettings => {
  const rest = { speed: localModel.speed, localModel, voices };
  if (voices.selected !== null) {
    const chosen = voices.voices.find(({ id }) => id === voices.selected);
    return {
      ...rest,
      modelId: voices.selected,
      ...(chosen && { voice: { id: chosen.id, name: chosen.name } }),
    };
  }
  if (!localModel.model) return rest;
  const { modelId } = localSpeechEngines[localModel.model.engine];
  const chosen = localModel.voices.find(({ id }) => id === localModel.voice);
  return { ...rest, modelId, ...(chosen && { voice: { id: chosen.id, name: chosen.name } }) };
};

export const observeSettings = () =>
  Stream.unwrap(
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      const voices = yield* SpeechVoices;
      return Stream.zipLatestWith(local.observeState(), voices.observeState(), settings);
    }),
  );

export const getSettings = Effect.fn("speechOutput.getSettings")(function* () {
  const local = yield* (yield* LocalSpeech).state();
  return settings(local, yield* (yield* SpeechVoices).state());
});

export const setSpeed = (speed: number) =>
  Effect.flatMap(LocalSpeech, (local) => local.setSpeed(speed));

/** One of Cake's own voices, one from an integration, or null for the default. */
export const selectVoice = Effect.fn("speechOutput.selectVoice")(function* (voice: string | null) {
  const voices = yield* SpeechVoices;
  if (
    voice !== null &&
    !(yield* (yield* LocalSpeech).state()).voices.some(({ id }) => id === voice)
  )
    return yield* voices.select(voice);
  yield* (yield* LocalSpeech).selectVoice(voice);
  yield* voices.select(null);
});

/** A chosen voice that fails says so. No other voice ever speaks in its place. */
export const synthesize = (request: SpeechOutputRequest) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      const voices = yield* SpeechVoices;
      const { speed, voices: own } = yield* local.state();
      const voice = request.voice ?? (yield* voices.state()).selected;
      return voice === null || own.some(({ id }) => id === voice)
        ? local.synthesize(request)
        : voices.synthesize(voice, request, speed);
    }),
  );
