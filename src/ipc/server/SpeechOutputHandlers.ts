import { Effect } from "effect";
import * as speechOutput from "../../domain/speech/speech-output";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import { SpeechVoices } from "../../services/speech/SpeechVoices";
import { SpeechOutputRpc } from "../protocol/SpeechOutputRpc";

export const speechOutputHandlers = SpeechOutputRpc.of({
  "speechOutput.observeSettings": () => speechOutput.observeSettings(),
  "speechOutput.getSettings": () => speechOutput.getSettings(),
  "speechOutput.installLocal": () => Effect.flatMap(LocalSpeech, (service) => service.install()),
  "speechOutput.removeLocal": () => Effect.flatMap(LocalSpeech, (service) => service.remove()),
  "speechOutput.removeOldDownloads": () =>
    Effect.flatMap(LocalSpeech, (service) => service.removeOldDownloads()),
  "speechOutput.selectVoice": ({ voice }) => speechOutput.selectVoice(voice),
  "speechOutput.downloadVoice": ({ voice }) =>
    Effect.flatMap(SpeechVoices, (service) => service.download(voice)),
  "speechOutput.removeVoice": ({ voice }) =>
    Effect.flatMap(SpeechVoices, (service) => service.remove(voice)),
  "speechOutput.setSpeed": ({ speed }) => speechOutput.setSpeed(speed),
  "speechOutput.synthesize": (request) => speechOutput.synthesize(request),
  // Voice mode's own account of what it said, beside the dictation steps in the desktop log.
  "speechOutput.trace": (event) => Effect.logInfo("Voice mode", event),
});
