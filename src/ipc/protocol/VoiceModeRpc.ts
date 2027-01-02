import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { TimedTranscript } from "../../contracts/dictation/dictation-data";
import { RecordedDictationError } from "../../contracts/dictation/recorded-dictation";
import { SpeechOutputAudio, SpeechOutputError } from "../../contracts/speech/speech-output-data";
import {
  ListenAnswer,
  ListenInput,
  RecognizeInput,
  SharedVoiceSettings,
  SpeakInput,
  VoiceModeCurrent,
  VoiceModeEnd,
  VoiceModeHold,
  VoiceModeOver,
  VoiceModeReport,
  VoiceModeState,
} from "../../contracts/speech/voice-mode-data";
import { VoiceTraceEvent } from "../../contracts/speech/voice-trace";

/**
 * Voice mode and recordings on a device that has only the microphone and the speaker. It opens nothing else of
 * dictation and voices to web clients: models, voices and settings stay in the desktop app.
 */
export const VoiceModeRpc = RpcGroup.make(
  Rpc.make("voiceMode.observe", { success: VoiceModeState, stream: true }),
  /** A desktop window tells what its user set. Pages only follow it. */
  Rpc.make("voiceMode.share", { payload: SharedVoiceSettings, success: Schema.Void }),
  Rpc.make("voiceMode.hold", { payload: VoiceModeHold, success: VoiceModeOver, stream: true }),
  /** Which chat is in voice mode, and on which device. */
  Rpc.make("voiceMode.observeHold", { success: VoiceModeCurrent, stream: true }),
  Rpc.make("voiceMode.report", { payload: VoiceModeReport, success: Schema.Void }),
  /** Ends voice mode from any device, without an answer from the one that has it. */
  Rpc.make("voiceMode.end", { payload: VoiceModeEnd, success: Schema.Void }),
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
