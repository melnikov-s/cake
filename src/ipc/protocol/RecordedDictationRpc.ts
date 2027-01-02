import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  RecordedDictationAvailability,
  ReportRecording,
} from "../../contracts/dictation/recorded-dictation";

/** Recordings of the browser app. Their sound goes to the Mac as in voice mode; see `VoiceModeRpc`. */
export const RecordedDictationRpc = RpcGroup.make(
  Rpc.make("recordedDictation.observeAvailability", {
    success: RecordedDictationAvailability,
    stream: true,
  }),
  Rpc.make("recordedDictation.report", { payload: ReportRecording, success: Schema.Void }),
);
