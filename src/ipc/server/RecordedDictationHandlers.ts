import { Effect, Stream } from "effect";
import { VoiceMode } from "../../services/voice-mode/VoiceMode";
import { RecordedDictationRpc } from "../protocol/RecordedDictationRpc";

export const recordedDictationHandlers = RecordedDictationRpc.of({
  "recordedDictation.observeAvailability": () =>
    Stream.unwrap(Effect.map(VoiceMode, (service) => service.observeAvailability())),
  "recordedDictation.report": ({ id, report }) =>
    Effect.logInfo("Phone dictation", { recording: id.slice(0, 8), ...report }),
});
