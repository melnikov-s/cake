import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  AppendRecording,
  AppendedRecording,
  CloseRecording,
  FinishedRecording,
  FinishRecording,
  RecordedDictationAvailability,
  RecordedDictationError,
} from "../../contracts/dictation/recorded-dictation";

/**
 * Transcribes speech recorded in the browser app. It opens nothing else of Dictation to web
 * clients: models, voices and settings stay in the desktop app.
 */
export const RecordedDictationRpc = RpcGroup.make(
  Rpc.make("recordedDictation.observeAvailability", {
    success: RecordedDictationAvailability,
    stream: true,
  }),
  Rpc.make("recordedDictation.append", {
    payload: AppendRecording,
    success: AppendedRecording,
    error: RecordedDictationError,
  }),
  Rpc.make("recordedDictation.finish", {
    payload: FinishRecording,
    success: FinishedRecording,
    error: RecordedDictationError,
  }),
  Rpc.make("recordedDictation.close", { payload: CloseRecording, success: Schema.Void }),
);
