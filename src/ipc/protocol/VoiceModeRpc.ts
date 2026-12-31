import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { TimedTranscript } from "../../contracts/dictation/dictation-data";
import { RecordedDictationError } from "../../contracts/dictation/recorded-dictation";
import { SpeechOutputAudio, SpeechOutputError } from "../../contracts/speech/speech-output-data";
import {
  ListenAnswer,
  ListenInput,
  RecognizeInput,
  SpeakInput,
  VoiceModeHold,
  VoiceModeSettings,
  VoiceModeState,
  VoiceModeTaken,
} from "../../contracts/speech/voice-mode-data";
import { VoiceTraceEvent } from "../../contracts/speech/voice-trace";

/**
 * Voice mode on a device that has only the microphone and the speaker. It opens nothing else of
 * dictation and voices to web clients: models, voices and settings stay in the desktop app.
 */
export const VoiceModeRpc = RpcGroup.make(
  Rpc.make("voiceMode.observe", { success: VoiceModeState, stream: true }),
  /** A desktop window tells what its user set. Pages only follow it. */
  Rpc.make("voiceMode.share", { payload: VoiceModeSettings, success: Schema.Void }),
  Rpc.make("voiceMode.hold", { payload: VoiceModeHold, success: VoiceModeTaken, stream: true }),
  Rpc.make("voiceMode.listen", {
    payload: ListenInput,
    success: ListenAnswer,
    error: RecordedDictationError,
  }),
  Rpc.make("voiceMode.recognize", {
    payload: RecognizeInput,
    success: TimedTranscript,
    error: RecordedDictationError,
  }),
  Rpc.make("voiceMode.speak", {
    payload: SpeakInput,
    success: SpeechOutputAudio,
    error: SpeechOutputError,
    stream: true,
  }),
  Rpc.make("voiceMode.trace", { payload: VoiceTraceEvent, success: Schema.Void }),
);
