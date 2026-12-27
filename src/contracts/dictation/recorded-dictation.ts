import { Schema } from "effect";
import { DictationTrace } from "./dictation-data";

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

/** Packets from `offset` on. Repeating a request is safe: Cake skips what it already has. */
export const AppendRecording = Schema.Struct({
  id: RecordingId,
  offset: PacketCount,
  /** See `framePackets`. Empty at the start, which only loads the speech model. */
  packets: Schema.String.check(Schema.isMaxLength(200_000), Schema.isBase64()),
});
export interface AppendRecording extends Schema.Schema.Type<typeof AppendRecording> {}

export const AppendedRecording = Schema.Struct({
  /** Packets Cake holds. Less than was sent when Cake restarted: send again from here. */
  received: PacketCount,
  engineReady: Schema.Boolean,
});
export interface AppendedRecording extends Schema.Schema.Type<typeof AppendedRecording> {}

export const FinishRecording = Schema.Struct({ id: RecordingId, packets: PacketCount });
export interface FinishRecording extends Schema.Schema.Type<typeof FinishRecording> {}

/** Metadata for the log. Never audio, text, a chat or an error message. */
export const RecordingReport = Schema.Struct({
  outcome: Schema.Literals(["inserted", "sent", "not-sent", "empty", "cancelled", "failed"]),
  recordedMs: Milliseconds,
  sentBytes: Count,
  requests: Count,
  reconnects: Count,
  interruptions: Count,
  failures: Count,
  /** From tapping Done or Send until the text arrived. */
  textAfterMs: Schema.optionalKey(Milliseconds),
  code: DictationTrace.fields.code,
});
export interface RecordingReport extends Schema.Schema.Type<typeof RecordingReport> {}
export const CloseRecording = Schema.Struct({ id: RecordingId, report: RecordingReport });
export interface CloseRecording extends Schema.Schema.Type<typeof CloseRecording> {}

export class RecordedDictationError extends Schema.TaggedError<RecordedDictationError>()(
  "RecordedDictationError",
  {
    /** `incomplete`: Cake lacks audio the page still has, for example after a restart. */
    code: Schema.Literals(["unavailable", "incomplete", "invalid", "engine"]),
    message: Schema.String,
  },
) {}
