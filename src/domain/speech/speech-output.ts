import { Effect, Stream } from "effect";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import { localSpeechEngines, speakingEngine } from "../../contracts/speech/local-speech-data";
import type {
  SpeechOutputRequest,
  SpeechOutputSettings,
} from "../../contracts/speech/speech-output-data";

export const observeSettings = () =>
  Stream.unwrap(
    Effect.map(LocalSpeech, (local) =>
      local.observeState().pipe(
        Stream.map((localModel): SpeechOutputSettings => {
          const engine = speakingEngine(localModel) ?? localModel.models[0]?.engine;
          const voice = engine && localSpeechEngines[engine];
          return {
            ...(voice && { modelId: voice.modelId, voice: voice.voice }),
            speed: localModel.speed,
            localModel,
          };
        }),
      ),
    ),
  );

export const setSpeed = (speed: number) =>
  Effect.flatMap(LocalSpeech, (local) => local.setSpeed(speed));

export const synthesize = (request: SpeechOutputRequest) =>
  Stream.unwrap(Effect.map(LocalSpeech, (local) => local.synthesize(request)));
