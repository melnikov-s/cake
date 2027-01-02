import {
  VocabularyChange,
  VocabularyListInput,
  VocabularyPage,
} from "../../contracts/dictation/vocabulary";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  DictationAudio,
  DictationError,
  DictationState,
  DictationTrace,
  DictationVoiceId,
  DictationVoiceIds,
  DictationVoiceList,
  VoiceEnrollment,
  VoiceEdit,
  VoiceSelection,
  SpeechDetectionAudio,
  SpeakerRoundId,
  TimedTranscript,
  VoiceDetection,
  VoiceDetectionAudio,
} from "../../contracts/dictation/dictation-data";

export const DictationRpc = RpcGroup.make(
  Rpc.make("dictation.listVocabulary", {
    payload: VocabularyListInput,
    success: VocabularyPage,
    error: DictationError,
  }),
  Rpc.make("dictation.changeVocabulary", {
    payload: VocabularyChange,
    success: Schema.Struct({ revision: Schema.Int }),
    error: DictationError,
  }),
  Rpc.make("dictation.installVocabulary", { success: Schema.Void, error: DictationError }),
  Rpc.make("dictation.observeState", { success: DictationState, stream: true }),
  Rpc.make("dictation.install", { success: Schema.Void, error: DictationError }),
  Rpc.make("dictation.setModelPath", {
    payload: { path: Schema.String },
    success: Schema.Void,
    error: DictationError,
  }),
  Rpc.make("dictation.remove", { success: Schema.Void, error: DictationError }),
  Rpc.make("dictation.prepare", { success: Schema.Void, error: DictationError }),
  Rpc.make("dictation.listVoices", { success: DictationVoiceList, error: DictationError }),
  Rpc.make("dictation.selectVoices", {
    payload: { selection: VoiceSelection },
    success: DictationVoiceList,
    error: DictationError,
  }),
  Rpc.make("dictation.enrollVoice", {
    payload: VoiceEnrollment,
    success: DictationVoiceList,
    error: DictationError,
  }),
  Rpc.make("dictation.renameVoice", {
    payload: VoiceEdit,
    success: DictationVoiceList,
    error: DictationError,
  }),
  Rpc.make("dictation.deleteVoice", {
    payload: { id: DictationVoiceId, selection: VoiceSelection },
    success: DictationVoiceList,
    error: DictationError,
  }),
  Rpc.make("dictation.prepareSpeaker", {
    payload: { voiceIds: DictationVoiceIds },
    success: Schema.Struct({ reused: Schema.Boolean }),
    error: DictationError,
  }),
  Rpc.make("dictation.release", { success: Schema.Void, error: DictationError }),
  Rpc.make("dictation.claim", {
    payload: { owner: Schema.String.check(Schema.isMaxLength(64)) },
    success: Schema.Struct({ claim: Schema.Int }),
  }),
  Rpc.make("dictation.setMuted", { payload: { muted: Schema.Boolean }, success: Schema.Void }),
  Rpc.make("dictation.trace", { payload: DictationTrace, success: Schema.Void }),
  Rpc.make("dictation.detectSpeech", {
    payload: SpeechDetectionAudio,
    success: Schema.Boolean,
    error: DictationError,
  }),
  Rpc.make("dictation.detectVoices", {
    payload: VoiceDetectionAudio,
    success: VoiceDetection,
    error: DictationError,
  }),
  Rpc.make("dictation.endRound", {
    payload: { speakerRoundId: SpeakerRoundId },
    success: Schema.Void,
    error: DictationError,
  }),
  Rpc.make("dictation.transcribe", {
    payload: DictationAudio,
    success: Schema.String,
    error: DictationError,
  }),
  Rpc.make("dictation.transcribeWords", {
    payload: DictationAudio,
    success: TimedTranscript,
    error: DictationError,
  }),
);
