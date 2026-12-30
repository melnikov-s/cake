import { Schema } from "effect";
import { LocalSpeechEngine } from "../../contracts/speech/local-speech-data";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  SpeechOutputAudio,
  SpeechOutputError,
  SpeechOutputRequest,
  SpeechOutputSettings,
} from "../../contracts/speech/speech-output-data";

import { VoiceTraceEvent } from "../../contracts/speech/voice-trace";
import { SpeechOutputSpeed } from "../../contracts/speech/speech-output-speed";

/** Native-only desktop group. Streaming synthesis is a command, not a retried observation. */
export const SpeechOutputRpc = RpcGroup.make(
  Rpc.make("speechOutput.observeSettings", {
    success: SpeechOutputSettings,
    error: SpeechOutputError,
    stream: true,
  }),
  Rpc.make("speechOutput.getSettings", { success: SpeechOutputSettings }),
  Rpc.make("speechOutput.installLocal", {
    success: Schema.Void,
    error: SpeechOutputError,
  }),
  Rpc.make("speechOutput.removeLocal", {
    payload: { engine: LocalSpeechEngine },
    success: Schema.Void,
    error: SpeechOutputError,
  }),
  Rpc.make("speechOutput.selectVoice", {
    payload: { voice: Schema.NullOr(Schema.String) },
    success: Schema.Void,
    error: SpeechOutputError,
  }),
  Rpc.make("speechOutput.downloadVoice", {
    payload: { voice: Schema.String },
    success: Schema.Void,
    error: SpeechOutputError,
  }),
  Rpc.make("speechOutput.removeVoice", {
    payload: { voice: Schema.String },
    success: Schema.Void,
    error: SpeechOutputError,
  }),
  Rpc.make("speechOutput.setSpeed", {
    payload: { speed: SpeechOutputSpeed },
    success: Schema.Void,
    error: SpeechOutputError,
  }),
  Rpc.make("speechOutput.synthesize", {
    payload: SpeechOutputRequest,
    success: SpeechOutputAudio,
    error: SpeechOutputError,
    stream: true,
  }),
  Rpc.make("speechOutput.trace", { payload: VoiceTraceEvent, success: Schema.Void }),
);
