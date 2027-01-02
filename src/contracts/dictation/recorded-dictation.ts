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
const Milliseconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Whether this Cake can transcribe a recording, and otherwise why not. */
export const RecordedDictationAvailability = Schema.Struct({
  problem: Schema.optionalKey(Schema.String),
});
export interface RecordedDictationAvailability extends Schema.Schema.Type<
  typeof RecordedDictationAvailability
> {}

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
  waitingFor: Schema.optionalKey(Schema.Literals(["mac", "model", "words"])),
  code: DictationTrace.fields.code,
});
export interface RecordingReport extends Schema.Schema.Type<typeof RecordingReport> {}
export const ReportRecording = Schema.Struct({ id: RecordingId, report: RecordingReport });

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
