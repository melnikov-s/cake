import { Schema } from "effect";
import { DictationDiscardFilters } from "../dictation/discard-filters";
import { MAX_APPENDED_PACKETS } from "../dictation/recorded-dictation";
import { SpeechDetectionThresholds, TextProcessingMode } from "../dictation/dictation-data";
import { SpeechOutputRequest, SpeechOutputSettings } from "./speech-output-data";

/**
 * The browser app: the page has the microphone and the speaker, the Mac the rest. Recordings are
 * heard the same way as voice mode.
 */

/** The speech detector judges this many samples at once: 256 ms at 16 kHz. */
export const DETECTOR_FRAME_SAMPLES = 4_096;
/** One minute. Both sides keep this much sound, so either can start over with the other's help. */
export const KEPT_SOUND_SAMPLES = 960_000;
/** Where a packet and a detector frame begin together. A stream can start over only there. */
export const STREAM_STEP_SAMPLES = 20_480;

const Id = Schema.String.check(Schema.isUUID(4));
const Position = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 }));

/** What the user set in the desktop app and voice mode follows on every device. */
export const VoiceModeSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Pauses, thresholds and the like. Never phrases, filters or voices of people. */
  tuning: Schema.Record(Schema.String.check(Schema.isMaxLength(60)), Schema.Finite),
  interruptions: Schema.Boolean,
  shortCommands: Schema.Boolean,
  textProcessingMode: TextProcessingMode,
});
export interface VoiceModeSettings extends Schema.Schema.Type<typeof VoiceModeSettings> {}

/** What a desktop window tells the Mac. Pages get no filters, because those are the user's words. */
export const SharedVoiceSettings = Schema.Struct({
  ...VoiceModeSettings.fields,
  discardFilters: DictationDiscardFilters,
});
export interface SharedVoiceSettings extends Schema.Schema.Type<typeof SharedVoiceSettings> {}

export const VoiceModeState = Schema.Struct({
  /** Why this Mac cannot listen or speak for a page. */
  problem: Schema.optionalKey(Schema.String),
  /** Missing until a desktop window has told them. */
  settings: Schema.optionalKey(VoiceModeSettings),
  speech: Schema.optionalKey(SpeechOutputSettings),
});
export interface VoiceModeState extends Schema.Schema.Type<typeof VoiceModeState> {}

export const VoiceDevice = Schema.Literals(["mac", "ipad", "iphone", "browser"]);
export type VoiceDevice = typeof VoiceDevice.Type;
/** One voice mode that was turned on, in one chat on one device. The latest one wins. */
export const VoiceModeHold = Schema.Struct({
  id: Id,
  device: VoiceDevice,
  sessionId: Schema.String,
});
export interface VoiceModeHold extends Schema.Schema.Type<typeof VoiceModeHold> {}
/** The voice mode that is on, if any. */
export const VoiceModeCurrent = Schema.Struct({ hold: Schema.optionalKey(VoiceModeHold) });
export interface VoiceModeCurrent extends Schema.Schema.Type<typeof VoiceModeCurrent> {}
/** Why voice mode ended without its own device: another one started or ended it, or it was away. */
export const VoiceModeOver = Schema.Union([
  Schema.Struct({ reason: Schema.Literals(["started", "ended"]), by: VoiceDevice }),
  Schema.Struct({ reason: Schema.Literal("lost") }),
]);
export type VoiceModeOver = typeof VoiceModeOver.Type;
/** `talking` also while an answer is due or plays. */
export const VoiceModeReport = Schema.Struct({
  id: Id,
  report: Schema.Literals(["off", "quiet", "talking"]),
});
export interface VoiceModeReport extends Schema.Schema.Type<typeof VoiceModeReport> {}
export const VoiceModeEnd = Schema.Struct({ id: Id, by: VoiceDevice });
export interface VoiceModeEnd extends Schema.Schema.Type<typeof VoiceModeEnd> {}
/** A device reports this often, because one that is gone says nothing. */
export const VOICE_REPORT_INTERVAL_MS = 15_000;
/**
 * Without a report for this long, voice mode is over on both sides. Longer than a minute, because a
 * browser may run the timers of a hidden tab only once a minute.
 */
export const VOICE_LEASE_MS = 90_000;

/** The next sound of one open microphone. Repeating a request is safe. */
export const ListenInput = Schema.Struct({
  id: Id,
  /** The position of the first packet, in samples. */
  offset: Position,
  /** See `framePackets`. */
  packets: Schema.String.check(Schema.isMaxLength(MAX_APPENDED_PACKETS * 400), Schema.isBase64()),
  /** The page knows the verdicts up to here. */
  judged: Position,
  /** Missing when nobody waits for verdicts any more, only for the words. */
  thresholds: Schema.optionalKey(SpeechDetectionThresholds),
});
export interface ListenInput extends Schema.Schema.Type<typeof ListenInput> {}
export const ListenAnswer = Schema.Struct({
  /** The Mac has the sound up to here. Less than was sent when Cake restarted: send from here. */
  received: Position,
  /** Where the first verdict begins, and one verdict for each frame from there. */
  from: Position,
  speech: Schema.Array(Schema.Boolean),
  /** Frames of this sound so far in which only a voice was heard that the user did not allow. */
  others: Schema.optionalKey(Schema.Int),
  /** Speech has been heard, and the Mac does not know yet whose. Its verdict comes later. */
  undecided: Schema.optionalKey(Schema.Boolean),
  /** Names the voices that count. Missing for everyone. Words from before a change are outdated. */
  voices: Schema.optionalKey(Schema.String),
  /** The Mac can't take any sound yet. Ask again, so that the page knows that it is there. */
  waitingFor: Schema.optionalKey(Schema.Literal("model")),
});
export interface ListenAnswer extends Schema.Schema.Type<typeof ListenAnswer> {}

/** The words of one utterance, from `start` to `to` in the sound of `id`. */
export const RecognizeInput = Schema.Struct({
  id: Id,
  utteranceId: Id,
  start: Position,
  to: Position,
  final: Schema.Boolean,
  /** See `DictationAudio`. */
  continues: Schema.optionalKey(Id),
  resumable: Schema.optionalKey(Schema.Boolean),
  /** Read through the last word at a pause, without ending this utterance. */
  flush: Schema.optionalKey(Schema.Boolean),
  wordTimes: Schema.optionalKey(Schema.Boolean),
});
export interface RecognizeInput extends Schema.Schema.Type<typeof RecognizeInput> {}

/** Speaks one phrase. Asking again with the same `id` continues after the first `from` chunks. */
export const SpeakInput = Schema.Struct({
  id: Id,
  text: SpeechOutputRequest.fields.text,
  from: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
});
export interface SpeakInput extends Schema.Schema.Type<typeof SpeakInput> {}
