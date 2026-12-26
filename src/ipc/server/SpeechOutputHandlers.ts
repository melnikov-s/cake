import { Effect } from "effect";
import * as speechOutput from "../../domain/speech/speech-output";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import { ElevenLabsSpeech } from "../../services/speech/ElevenLabsSpeech";
import { SpeechOutputRpc } from "../protocol/SpeechOutputRpc";

export const speechOutputHandlers = SpeechOutputRpc.of({
  "speechOutput.observeSettings": () => speechOutput.observeSettings(),
  "speechOutput.setProvider": ({ provider }) => speechOutput.setProvider(provider),
  "speechOutput.installLocal": () => Effect.flatMap(LocalSpeech, (service) => service.install()),
  "speechOutput.removeLocal": ({ engine }) =>
    Effect.flatMap(LocalSpeech, (service) => service.remove(engine)),
  "speechOutput.setApiKey": ({ key }) =>
    Effect.flatMap(ElevenLabsSpeech, (service) => service.setApiKey(key)),
  "speechOutput.setVoice": ({ voiceId }) => speechOutput.setVoice(voiceId),
  "speechOutput.setSpeed": ({ speed }) => speechOutput.setSpeed(speed),
  "speechOutput.listVoices": () => speechOutput.listVoices(),
  "speechOutput.synthesize": (request) => speechOutput.synthesize(request),
  // Voice mode's own account of what it said, beside the dictation steps in the desktop log.
  "speechOutput.trace": (event) => Effect.logInfo("Voice mode", event),
});
