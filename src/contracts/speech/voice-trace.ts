import { Schema } from "effect";
import { SpeechEndProblem, SpeechEndVerdict } from "../dictation/speech-end";

/** Why voice mode ended. */
export const VoiceExitReason = Schema.Literals([
  "user",
  "screen-locked",
  "sleep",
  // The drop-down Cake Chat was dismissed.
  "window-hidden",
  // Voice mode or dictation started in another Cake window.
  "other-window",
  // Voice mode started on another device, for example an iPad.
  "other-device",
  // Ended from another device that shows the chat.
  "ended-elsewhere",
  // Cake heard nothing from this device for too long: locked, closed or without a connection.
  "device-away",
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
  // A newer line was ready or had begun.
  "outdated",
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

/** What became of something the microphone picked up. */
export const VoiceHeardOutcome = Schema.Literals([
  "sent",
  // The words stay in the message box; the reason says why.
  "kept",
  // A widget that joined voice mode has the words, and sends them with its next turn.
  "to-widget",
  // Said over an answer, and not recognized as an interruption in time.
  "ignored",
  "empty",
  // A word or two that nobody said: the recognizer made them of a noise.
  "noise",
  // A discard filter of the user dropped the words.
  "discarded",
  // The microphone closed first.
  "stopped",
  // The user threw the words away.
  "cleared",
]);
export type VoiceHeardOutcome = typeof VoiceHeardOutcome.Type;
export const VoiceKeptReason = Schema.Literals([
  // The user typed in the message box or sent it meanwhile.
  "edited",
  "cancelled",
  "too-long",
  "more-speech",
  "not-accepted",
  // Said while the agent worked or spoke. Goes out in the user's own turn, or with Send.
  "agents-turn",
]);
export type VoiceKeptReason = typeof VoiceKeptReason.Type;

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
  Schema.Struct({ ...context, step: Schema.Literals(["started", "muted", "unmuted"]) }),
  Schema.Struct({
    ...context,
    step: Schema.Literal("ended"),
    reason: VoiceExitReason,
    /** How much was taken for speech, and the loudest sample. */
    speechMs: Schema.Finite,
    peak: Schema.Finite,
    /** Speech that did not count, because the user did not allow the voice. */
    otherVoicesMs: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    ...context,
    step: Schema.Literal("heard"),
    outcome: VoiceHeardOutcome,
    reason: Schema.optionalKey(VoiceKeptReason),
    /** Words were recognized in it. */
    recognized: Schema.Boolean,
    durationMs: Count,
    /** Percent, for a few words alone: how sure the recognizer was, and how much it was speech. */
    confidence: Schema.optionalKey(Count),
    speech: Schema.optionalKey(Count),
  }),
  Schema.Struct({
    ...context,
    step: Schema.Literal("microphone-retry"),
    attempt: Count,
    code: Schema.Literals(["ended", "busy", "engine", "connection"]),
  }),
  Schema.Struct({
    ...context,
    /** One pause in which Cake looked whether the user had finished. Times count from their last sound. */
    step: Schema.Literal("speech-end"),
    outcome: Schema.Literals(["sent", "resumed", "not-sent"]),
    verdict: Schema.optionalKey(SpeechEndVerdict),
    /** A classifier's scores in percent. Each has its own field, because the log drops nested ones. */
    finished: Schema.optionalKey(Count),
    unsure: Schema.optionalKey(Count),
    unfinished: Schema.optionalKey(Count),
    /** Why the usual pause decided instead. */
    reason: Schema.optionalKey(SpeechEndProblem),
    /**
     * The final recognition has other words than the model was asked about, apart from case and
     * punctuation. Missing if the pause was over before it.
     */
    wordsChanged: Schema.optionalKey(Schema.Boolean),
    askedMs: Schema.optionalKey(Count),
    answeredMs: Schema.optionalKey(Count),
    elapsedMs: Count,
  }),
  Schema.Struct({
    ...context,
    /**
     * One spoken turn, until its answer can be heard. Times count from the end of the last piece of
     * sound that the detector took for speech, so they are estimates by up to one such piece. Steps
     * overlap: the voice starts while the agent still writes. A missing time was not observed.
     */
    step: Schema.Literal("turn"),
    /** The message's ID, which the backend's lines about this turn have too. */
    turn: Schema.optionalKey(Id),
    /** The agent was still working when it was sent. */
    busy: Schema.optionalKey(Schema.Boolean),
    recognitionMs: Schema.optionalKey(Count),
    recognizedMs: Schema.optionalKey(Count),
    /** The end-of-speech model, if one was asked. */
    askedMs: Schema.optionalKey(Count),
    answeredMs: Schema.optionalKey(Count),
    /** The pause was over and nothing else held the turn. */
    endedMs: Schema.optionalKey(Count),
    /** The widget had written the message and drawn its pictures. */
    writtenMs: Schema.optionalKey(Count),
    /** The pictures were read, and the message left this window. */
    dispatchedMs: Schema.optionalKey(Count),
    acceptedMs: Schema.optionalKey(Count),
    /** The message was in the chat, and the first text of the answer. */
    shownMs: Schema.optionalKey(Count),
    firstTextMs: Schema.optionalKey(Count),
    /** The voice was asked for its first sound, and gave it. */
    synthesisMs: Schema.optionalKey(Count),
    audioMs: Schema.optionalKey(Count),
    /** Estimate: the end of the first sound that was played, minus its length. */
    playedMs: Schema.optionalKey(Count),
    /** New pictures, for the agent and the user, and those that went without being drawn again. */
    pictures: Schema.optionalKey(Count),
    pictureBytes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
    ),
    repeatedPictures: Schema.optionalKey(Count),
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
    /** The longest time that the voice ran out of sound inside a sentence and between two. */
    gapInsideMs: Schema.optionalKey(Count),
    gapBetweenMs: Schema.optionalKey(Count),
    /** The longest time that the device stood still with sound left to play. */
    heldMs: Schema.optionalKey(Count),
    elapsedMs: Count,
  }),
]);
export type VoiceTraceEvent = typeof VoiceTraceEvent.Type;
