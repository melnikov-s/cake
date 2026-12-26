import { Schema } from "effect";

/** Why voice mode ended. */
export const VoiceExitReason = Schema.Literals([
  "user",
  "screen-locked",
  "sleep",
  // The drop-down Cake Chat was dismissed.
  "window-hidden",
  // Voice mode or dictation started in another Cake window.
  "other-window",
  "chat-changed",
  "dictation-started",
  "speech-disabled",
  "restarted",
  "window-closed",
  "microphone",
  "recognition",
  "message-not-accepted",
  "speech-engine",
  "speech-engine-stalled",
  "playback",
  "playback-stalled",
  "too-many-phrases",
  "setup",
]);
export type VoiceExitReason = typeof VoiceExitReason.Type;

/** Why a reply, or part of one, was not spoken. */
export const VoiceSilenceReason = Schema.Literals([
  // Taken for something from before the current question.
  "history",
  // Asked, or already being answered, before voice mode was on.
  "asked-before-voice-mode",
  "interrupted",
  // The agent marked it as text for the chat only.
  "display-only",
  // An integration changed the channel of a reply that was being spoken.
  "channel-changed",
  "incomplete",
  "nothing-to-say",
  "voice-mode-ended",
  // Background announcements.
  "too-long",
  "expired",
  "pushed-out",
]);
export type VoiceSilenceReason = typeof VoiceSilenceReason.Type;

const Id = Schema.String.check(Schema.isMaxLength(36));
const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }));
const context = {
  /** Random, one for each time voice mode is turned on. */
  run: Id,
  agent: Schema.Literals(["pi", "claude", "antigravity", "custom", "unknown"]),
};

/**
 * Desktop-log lines about voice mode. Every field is a number, a flag, a random ID or one of a
 * fixed set of words, so that text, transcripts, audio, paths and device names cannot get in.
 */
export const VoiceTraceEvent = Schema.Union([
  Schema.Struct({ ...context, step: Schema.Literal("started") }),
  Schema.Struct({ ...context, step: Schema.Literal("ended"), reason: VoiceExitReason }),
  Schema.Struct({
    ...context,
    step: Schema.Literal("microphone-retry"),
    attempt: Count,
    code: Schema.Literals(["ended", "busy", "engine", "connection"]),
  }),
  Schema.Struct({
    ...context,
    step: Schema.Literal("reply"),
    reply: Id,
    kind: Schema.Literals(["ack", "answer", "result", "prose"]),
    outcome: Schema.Literals(["spoken", "partly-spoken", "silent"]),
    reason: Schema.optionalKey(VoiceSilenceReason),
    /** It had nothing that can be read aloud, so a short line said that it is in the chat. */
    substituted: Schema.optionalKey(Schema.Boolean),
    background: Schema.optionalKey(Schema.Boolean),
    characters: Count,
    phrases: Count,
    played: Count,
    elapsedMs: Count,
  }),
]);
export type VoiceTraceEvent = typeof VoiceTraceEvent.Type;
