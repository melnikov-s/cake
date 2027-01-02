import { Schema } from "effect";
import { DictationDiscardFilters } from "./discard-filters";

/** Total native preparation budget, including optional vocabulary warmup. */
export const DICTATION_PREPARATION_TIMEOUT_MS = 180_000;
export const DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS = 30_000;
export const speakerPreparationMessage = (timeout: boolean) =>
  `Voice filter ${timeout ? "preparation timed out" : "could not prepare"}. Retry dictation or check your selected voices in Voice & Dictation settings.`;

export const TextProcessingMode = Schema.Literals(["raw", "utility"]);
export type TextProcessingMode = typeof TextProcessingMode.Type;

export const DictationState = Schema.Struct({
  supported: Schema.Boolean,
  status: Schema.Literals(["missing", "installed", "installing", "loading", "ready", "error"]),
  modelPath: Schema.optional(Schema.String),
  managedModelPath: Schema.String,
  engineAvailable: Schema.Boolean,
  vocabularyRevision: Schema.Int,
  vocabularyCount: Schema.Int,
  vocabularyInstalled: Schema.Boolean,
  message: Schema.optional(Schema.String),
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  /** Dictation mute shared by every window; in memory only. */
  muted: Schema.Boolean,
  /** The window whose capture feeds the one native engine; the latest claim wins. */
  captureOwner: Schema.optional(Schema.String),
  /** Increments on every claim, so a window can ignore claims older than its own. */
  captureClaim: Schema.Int,
  /** Increments when the voice library or the allowed voices change, in whatever window. */
  voicesRevision: Schema.optionalKey(Schema.Int),
});
export interface DictationState extends Schema.Schema.Type<typeof DictationState> {}

const speechProbabilityThreshold = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0.05),
  Schema.isLessThanOrEqualTo(0.95),
);
export const SpeechDetectionThresholds = Schema.Struct({
  start: speechProbabilityThreshold,
  continuation: speechProbabilityThreshold,
}).check(Schema.makeFilter((thresholds) => thresholds.continuation <= thresholds.start));
export interface SpeechDetectionThresholds extends Schema.Schema.Type<
  typeof SpeechDetectionThresholds
> {}

export const SpeechRecognitionSettings = Schema.Struct({
  thresholds: SpeechDetectionThresholds,
  minimumSpeechMs: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(100),
    Schema.isLessThanOrEqualTo(1000),
  ),
  prerollMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1000)),
  maximumUtteranceSeconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(5),
    Schema.isLessThanOrEqualTo(60),
  ),
});
export interface SpeechRecognitionSettings extends Schema.Schema.Type<
  typeof SpeechRecognitionSettings
> {}

export const DictationVoiceId = Schema.Union([
  Schema.Literal("me"),
  Schema.String.check(Schema.isUUID()),
]);
export const DictationVoiceIds = Schema.Array(DictationVoiceId).check(Schema.isUnique());
export const DictationVoice = Schema.Struct({
  id: DictationVoiceId,
  personal: Schema.optionalKey(Schema.Boolean),
  name: Schema.String.check(Schema.isMaxLength(80), Schema.isPattern(/\S/)),
});
export interface DictationVoice extends Schema.Schema.Type<typeof DictationVoice> {}
export const VoiceSelection = Schema.NullOr(DictationVoiceIds);
export const DictationVoiceList = Schema.Struct({
  voices: Schema.Array(DictationVoice),
  // Absent only on a fresh install or before the first encrypted policy save.
  selection: Schema.optionalKey(VoiceSelection),
});
export const isPersonalVoice = (voice: DictationVoice) =>
  voice.id === "me" || voice.personal === true;
export const VoiceEdit = Schema.Struct({ ...DictationVoice.fields, selection: VoiceSelection });
export interface VoiceEdit extends Schema.Schema.Type<typeof VoiceEdit> {}
export interface DictationVoiceList extends Schema.Schema.Type<typeof DictationVoiceList> {}

/** One independent 2–8 second recording. Only the derived embedding is persisted. */
export const VoiceEnrollment = Schema.Struct({
  ...VoiceEdit.fields,
  samples: Schema.Array(
    Schema.String.check(
      Schema.isMinLength(170_668),
      Schema.isMaxLength(682_668),
      Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/),
    ),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(1)),
});
export interface VoiceEnrollment extends Schema.Schema.Type<typeof VoiceEnrollment> {}

export const SpeakerRoundId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));

/** Bounded mono, 16 kHz, little-endian float32 PCM. Never persisted.
 * Both input workflows capture shared recognition settings for the utterance. */
export const DictationAudio = Schema.Struct({
  utteranceId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  pcm: Schema.String.check(Schema.isMaxLength(854_000), Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/)),
  final: Schema.Boolean,
  /** The user has paused: include their last words in this result, and keep the utterance open. */
  flush: Schema.optionalKey(Schema.Boolean),
  /** The finished utterance that this one goes on from: its words can still change. */
  continues: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  ),
  /** Another utterance may go on from this one. */
  resumable: Schema.optionalKey(Schema.Boolean),
  speakerRoundId: Schema.optionalKey(SpeakerRoundId),
  voiceIds: Schema.optionalKey(DictationVoiceIds),
  settings: Schema.optionalKey(SpeechRecognitionSettings),
  /** Dropped if the finished utterance has no other words. */
  discardFilters: Schema.optionalKey(DictationDiscardFilters),
}).check(
  Schema.makeFilter(
    (audio) => (audio.speakerRoundId === undefined) === (audio.voiceIds === undefined),
  ),
);
export interface DictationAudio extends Schema.Schema.Type<typeof DictationAudio> {}

/** One recognized word and when it was spoken, counted from the utterance's first sample. */
export const SpokenWord = Schema.Struct({
  text: Schema.String,
  startMs: Schema.Number,
  endMs: Schema.Number,
});
export interface SpokenWord extends Schema.Schema.Type<typeof SpokenWord> {}
const Share = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
/** What speaks for and against a few words having been said at all. */
export const SpeechEvidence = Schema.Struct({
  /** How sure the recognizer is of its least certain piece of a word. */
  confidence: Share,
  /** How much the sound is speech and not, for example, a cough, by the classifier of macOS. */
  speech: Share,
});
export interface SpeechEvidence extends Schema.Schema.Type<typeof SpeechEvidence> {}
/** `words` is missing when the engine could not time them; `text` is always complete. */
export const TimedTranscript = Schema.Struct({
  text: Schema.String,
  /** What the utterances before it say as of now. Missing if the recognizer no longer has them. */
  earlier: Schema.optionalKey(Schema.String),
  words: Schema.optionalKey(Schema.Array(SpokenWord)),
  /** Missing for more than three words, which the recognizer does not invent. */
  evidence: Schema.optionalKey(SpeechEvidence),
  /** There were words, and a discard filter of the user dropped them. */
  discarded: Schema.optionalKey(Schema.Literal(true)),
});
export interface TimedTranscript extends Schema.Schema.Type<typeof TimedTranscript> {}

/** One detector frame (at most 256 ms), scoped to a microphone capture generation.
 * Dictation and voice mode supply the same capture-local probability thresholds. */
export const SpeechDetectionAudio = Schema.Struct({
  captureId: DictationAudio.fields.utteranceId,
  pcm: Schema.String.check(Schema.isMaxLength(21_848), Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/)),
  thresholds: Schema.optionalKey(SpeechDetectionThresholds),
});
export interface SpeechDetectionAudio extends Schema.Schema.Type<typeof SpeechDetectionAudio> {}

/** The same frame, when only the speech of these voices counts. */
export const VoiceDetectionAudio = Schema.Struct({
  ...SpeechDetectionAudio.fields,
  voiceIds: DictationVoiceIds,
});
export interface VoiceDetectionAudio extends Schema.Schema.Type<typeof VoiceDetectionAudio> {}
/** Whose voice it is takes a moment, so a frame with speech gets its verdict with a later one. */
export const VoiceDetection = Schema.Struct({
  /** One verdict for each frame that is decided now, in the order in which they came. */
  verdicts: Schema.Array(Schema.Boolean),
  /** How many of them had only speech of somebody else. */
  others: Schema.Int,
  /** Speech has been heard, and nobody knows yet whose. */
  undecided: Schema.Boolean,
});
export interface VoiceDetection extends Schema.Schema.Type<typeof VoiceDetection> {}

/** Stable recovery categories, never inferred from native stderr or user-facing messages. */
export const DictationErrorCode = Schema.Literals([
  "configuration",
  "engine-timeout",
  "engine-exit",
  "engine-not-ready",
  "speaker-preparation-timeout",
  "speaker-preparation-failed",
  "stopped",
  "unknown",
]);
export type DictationErrorCode = typeof DictationErrorCode.Type;

export class DictationError extends Schema.TaggedError<DictationError>()("DictationError", {
  code: DictationErrorCode,
  message: Schema.String,
}) {}

/** Desktop-log breadcrumbs for capture and voice-command decisions. Metadata only: never audio,
 * transcripts, draft text, paths or native/user-facing error prose. */
export const DictationTraceStep = Schema.Literals([
  "start-requested",
  "focus-ignored",
  "model-load-requested",
  "model-load-finished",
  "engine-ready",
  "speaker-prepare-requested",
  "speaker-prepare-finished",
  "mic-open-requested",
  "mic-opened",
  "listening",
  "cancelled",
  "ended",
  "failed",
  "retry-scheduled",
  "voice-pause-reset",
  "voice-final",
  "voice-submit",
]);
export type DictationTraceStep = typeof DictationTraceStep.Type;
const DictationTraceToken = Schema.String.check(Schema.isMaxLength(64));
export const DictationTrace = Schema.Struct({
  attempt: DictationTraceToken,
  step: DictationTraceStep,
  field: Schema.optional(DictationTraceToken),
  utterance: Schema.optional(DictationTraceToken),
  voiceSubmit: Schema.optional(Schema.Boolean),
  speakerFilter: Schema.optionalKey(Schema.Boolean),
  speakerRound: Schema.optionalKey(DictationTraceToken),
  reused: Schema.optionalKey(Schema.Boolean),
  quietMs: Schema.optional(
    Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  /** Why capture began/ended, or how a finalized utterance was handled. */
  reason: Schema.optional(DictationTraceToken),
  stage: Schema.optional(DictationTraceToken),
  code: Schema.optional(DictationTraceToken),
  elapsedMs: Schema.optional(
    Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  retry: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** On `ended`: how much was taken for speech, the loudest sample, and whether it became words. */
  speechMs: Schema.optionalKey(Schema.Finite),
  peak: Schema.optionalKey(Schema.Finite),
  recognized: Schema.optionalKey(Schema.Boolean),
  /** Speech of people who are not allowed. */
  otherVoicesMs: Schema.optionalKey(Schema.Finite),
});
export interface DictationTrace extends Schema.Schema.Type<typeof DictationTrace> {}
