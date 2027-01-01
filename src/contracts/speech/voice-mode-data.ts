import { Schema } from "effect";
import { MAX_APPENDED_PACKETS } from "../dictation/recorded-dictation";
import { SpeechDetectionThresholds, TextProcessingMode } from "../dictation/dictation-data";
import { SpeechOutputRequest, SpeechOutputSettings } from "./speech-output-data";

/** Voice mode in the browser app: the page has the microphone and the speaker, the Mac the rest. */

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
/** One voice mode that was turned on, on one device. The latest one wins. */
export const VoiceModeHold = Schema.Struct({
  id: Id,
  device: VoiceDevice,
});
export interface VoiceModeHold extends Schema.Schema.Type<typeof VoiceModeHold> {}
/** Voice mode was turned on somewhere else. */
export const VoiceModeTaken = Schema.Struct({ by: VoiceDevice });
export interface VoiceModeTaken extends Schema.Schema.Type<typeof VoiceModeTaken> {}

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
});
export interface ListenAnswer extends Schema.Schema.Type<typeof ListenAnswer> {}

/** The words of one utterance, from `start` to `to` in the sound of `id`. */
export const RecognizeInput = Schema.Struct({
  id: Id,
  utteranceId: Id,
  start: Position,
  to: Position,
  final: Schema.Boolean,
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
