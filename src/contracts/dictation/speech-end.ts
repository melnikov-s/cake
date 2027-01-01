import { Schema } from "effect";
import { ThinkingLevel } from "../models/catalog";
import { NonChatModelReference } from "../models/non-chat-model-data";

/** Judges in voice mode whether the user has finished talking. */
export const SpeechEndModel = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("classifier"),
    provider: NonChatModelReference.fields.provider,
    modelId: NonChatModelReference.fields.modelId,
  }),
  Schema.Struct({
    kind: Schema.Literal("chat"),
    provider: NonChatModelReference.fields.provider,
    modelId: NonChatModelReference.fields.modelId,
    thinkingLevel: ThinkingLevel,
  }),
]);
export type SpeechEndModel = typeof SpeechEndModel.Type;

export const SpeechEndVerdict = Schema.Literals(["finished", "unsure", "unfinished"]);
export type SpeechEndVerdict = typeof SpeechEndVerdict.Type;

/** Why there is no verdict. That pause then ends as if detection were off. */
export const SpeechEndProblem = Schema.Literals([
  "too-slow",
  "no-credit",
  "signed-out",
  "model-missing",
  "offline",
  "busy",
  "failed",
]);
export type SpeechEndProblem = typeof SpeechEndProblem.Type;

/** What is sent to the provider at a pause: the newest part of both texts. */
export const SPEECH_END_REPLY_CHARACTERS = 300;
export const SPEECH_END_SPOKEN_CHARACTERS = 1_000;

export const SpeechEndQuestion = Schema.Struct({
  reply: Schema.String.check(Schema.isMaxLength(SPEECH_END_REPLY_CHARACTERS)),
  spoken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(SPEECH_END_SPOKEN_CHARACTERS),
  ),
  /** After this the pause is over, so an answer is of no use. */
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
});
export interface SpeechEndQuestion extends Schema.Schema.Type<typeof SpeechEndQuestion> {}

/** Set while Cake has stopped asking for a while. */
export const SpeechEndStatus = Schema.Struct({
  paused: Schema.NullOr(SpeechEndProblem),
  /** When this stretch of failures began, which tells it from the next. */
  episode: Schema.Int,
});
export interface SpeechEndStatus extends Schema.Schema.Type<typeof SpeechEndStatus> {}

const Percent = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
/** How likely a classifier thinks each verdict is. */
export const SpeechEndScores = Schema.Struct({
  finished: Percent,
  unsure: Percent,
  unfinished: Percent,
});
export interface SpeechEndScores extends Schema.Schema.Type<typeof SpeechEndScores> {}

export const SpeechEndAnswer = Schema.Union([
  Schema.Struct({
    verdict: SpeechEndVerdict,
    /** Only classifiers give them. */
    scores: Schema.NullOr(SpeechEndScores),
  }),
  Schema.Struct({ problem: SpeechEndProblem, status: SpeechEndStatus }),
]);
export type SpeechEndAnswer = typeof SpeechEndAnswer.Type;

const problems = {
  "too-slow": "It answers too slowly.",
  "no-credit": "Its provider has no credit left.",
  "signed-out": "Its provider is signed out.",
  "model-missing": "It isn’t available any more.",
  offline: "Its provider can’t be reached.",
  busy: "Its provider refuses more requests for now.",
  failed: "It keeps failing.",
} satisfies Record<SpeechEndProblem, string>;

/** For the notice and for Settings, both next to the name of the setting. */
export const speechEndPausedMessage = (problem: SpeechEndProblem) =>
  `${problems[problem]} Voice mode sends after your usual pause and tries the model again by itself.`;
