import { Effect, Stream } from "effect";
import * as voiceMode from "../../domain/speech/voice-mode";
import { ChatVoicePresence } from "../../services/cake-chats/ChatVoicePresence";
import { VoiceMode } from "../../services/voice-mode/VoiceMode";
import { VoiceModeRpc } from "../protocol/VoiceModeRpc";

export const voiceModeHandlers = VoiceModeRpc.of({
  "voiceMode.observe": () => voiceMode.observe(),
  "voiceMode.share": (settings) =>
    Effect.flatMap(VoiceMode, (service) => service.setSettings(settings)),
  "voiceMode.hold": (input) =>
    Stream.unwrap(Effect.map(ChatVoicePresence, (presence) => presence.hold(input))),
  "voiceMode.observeHold": () =>
    Stream.unwrap(Effect.map(ChatVoicePresence, (presence) => presence.observe())),
  "voiceMode.report": ({ id, report }) =>
    Effect.flatMap(ChatVoicePresence, (presence) => presence.report(id, report)),
  "voiceMode.end": ({ id, by }) =>
    Effect.flatMap(ChatVoicePresence, (presence) => presence.end(id, by)),
  "voiceMode.listen": (input) => Effect.flatMap(VoiceMode, (service) => service.listen(input)),
  "voiceMode.recognize": (input) =>
    Effect.flatMap(VoiceMode, (service) => service.recognize(input)),
  "voiceMode.speak": (input) => voiceMode.speak(input),
  "voiceMode.trace": (event) => Effect.logInfo("Voice mode", { ...event, device: "browser" }),
});
