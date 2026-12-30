import { Effect, Stream } from "effect";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import { SpeechVoices } from "../../services/speech/SpeechVoices";
import {
  localSpeechEngines,
  speakingEngine,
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
  const engine = speakingEngine(localModel) ?? localModel.models[0]?.engine;
  const voice = engine && localSpeechEngines[engine];
  return { ...rest, ...(voice && { modelId: voice.modelId, voice: voice.voice }) };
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

/** A chosen voice that fails says so. The default voice never speaks in its place. */
export const synthesize = (request: SpeechOutputRequest) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      const voices = yield* SpeechVoices;
      const { selected } = yield* voices.state();
      if (selected === null) return local.synthesize(request);
      return local.observeState().pipe(
        Stream.take(1),
        Stream.flatMap(({ speed }) => voices.synthesize(selected, request, speed)),
      );
    }),
  );
