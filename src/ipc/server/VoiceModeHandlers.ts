import { Effect, Stream } from "effect";
import * as voiceMode from "../../domain/speech/voice-mode";
import { VoiceMode } from "../../services/voice-mode/VoiceMode";
import { VoiceModeRpc } from "../protocol/VoiceModeRpc";

export const voiceModeHandlers = VoiceModeRpc.of({
  "voiceMode.observe": () => voiceMode.observe(),
  "voiceMode.share": (settings) =>
    Effect.flatMap(VoiceMode, (service) => service.setSettings(settings)),
  "voiceMode.hold": (input) =>
    Stream.unwrap(Effect.map(VoiceMode, (service) => service.hold(input))),
  "voiceMode.listen": (input) => Effect.flatMap(VoiceMode, (service) => service.listen(input)),
  "voiceMode.recognize": (input) =>
    Effect.flatMap(VoiceMode, (service) => service.recognize(input)),
  "voiceMode.speak": (input) => voiceMode.speak(input),
  "voiceMode.trace": (event) => Effect.logInfo("Voice mode", { ...event, device: "browser" }),
});
