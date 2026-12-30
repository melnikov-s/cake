import { Schema } from "effect";
import { DictationTrace, TimedTranscript } from "./dictation-data";

/** Speech recorded in the browser app travels as Opus: 16 kHz mono in 20 ms packets. */
export const RECORDED_SAMPLE_RATE = 16_000;
export const RECORDED_PACKET_MS = 20;
export const RECORDED_BITS_PER_SECOND = 20_000;
/** Twenty minutes. */
export const MAX_RECORDED_PACKETS = 60_000;
/** Ten seconds, the most the native engine takes at once. */
export const MAX_APPENDED_PACKETS = 500;

const RecordingId = Schema.String.check(Schema.isUUID(4));
const PacketCount = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(MAX_RECORDED_PACKETS),
);
const Milliseconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Whether this Cake can transcribe a recording, and otherwise why not. */
export const RecordedDictationAvailability = Schema.Struct({
  problem: Schema.optionalKey(Schema.String),
});
export interface RecordedDictationAvailability extends Schema.Schema.Type<
  typeof RecordedDictationAvailability
> {}

const Packets = Schema.Struct({
  id: RecordingId,
  offset: PacketCount,
  /** See `framePackets`. */
  packets: Schema.String.check(Schema.isMaxLength(200_000), Schema.isBase64()),
});

/** Packets from `offset` on. Repeating a request is safe: Cake skips what it already has. */
export const AppendRecording = Packets;
export interface AppendRecording extends Schema.Schema.Type<typeof AppendRecording> {}

export const AppendedRecording = Schema.Struct({
  /** Packets Cake holds. Less than was sent when Cake restarted: send again from here. */
  received: PacketCount,
});
export interface AppendedRecording extends Schema.Schema.Type<typeof AppendedRecording> {}

/**
 * Brings the end of the recording along, so one answer is enough on a slow connection. `total`
 * says how many packets the whole recording has.
 */
export const FinishRecording = Schema.Struct({
  ...Packets.fields,
  total: PacketCount,
  /** Also say when each word was spoken, counted in the recorded sound. */
  wordTimes: Schema.optionalKey(Schema.Boolean),
});
export interface FinishRecording extends Schema.Schema.Type<typeof FinishRecording> {}

/** What the Mac still does when it has no text yet. The page asks again. */
export const RecordingProgress = Schema.Literals(["model", "words"]);
export type RecordingProgress = typeof RecordingProgress.Type;
export const FinishedRecording = Schema.Union([
  TimedTranscript,
  Schema.Struct({ waitingFor: RecordingProgress }),
]);
export type FinishedRecording = typeof FinishedRecording.Type;

/** Metadata for the log. Never audio, text, a chat or an error message. */
export const RecordingReport = Schema.Struct({
  /** `transcribed`: a widget got the words. */
  outcome: Schema.Literals([
    "inserted",
    "sent",
    "not-sent",
    "empty",
    "cancelled",
    "failed",
    "transcribed",
  ]),
  recordedMs: Milliseconds,
  sentBytes: Count,
  requests: Count,
  reconnects: Count,
  interruptions: Count,
  failures: Count,
  /** From tapping Done or Send until the text arrived, or until it failed or was cancelled. */
  waitedMs: Schema.optionalKey(Milliseconds),
  /** What that wait was for at its end. `mac`: no answer had arrived for a while. */
  waitingFor: Schema.optionalKey(Schema.Literals(["mac", ...RecordingProgress.literals])),
  code: DictationTrace.fields.code,
});
export interface RecordingReport extends Schema.Schema.Type<typeof RecordingReport> {}
export const CloseRecording = Schema.Struct({ id: RecordingId, report: RecordingReport });
export interface CloseRecording extends Schema.Schema.Type<typeof CloseRecording> {}

export class RecordedDictationError extends Schema.TaggedError<RecordedDictationError>()(
  "RecordedDictationError",
  {
    /**
     * `incomplete`: Cake lacks audio the page still has, for example after a restart.
     * `model`: the speech model did not load in time.
     */
    code: Schema.Literals(["unavailable", "incomplete", "invalid", "engine", "model"]),
    message: Schema.String,
  },
) {}
