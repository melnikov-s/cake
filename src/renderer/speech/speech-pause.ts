import {
  SPEECH_END_REPLY_CHARACTERS,
  SPEECH_END_SPOKEN_CHARACTERS,
  type SpeechEndAnswer,
  type SpeechEndQuestion,
} from "../../contracts/dictation/speech-end";
import type { VoiceTraceEvent } from "../../contracts/speech/voice-trace";
import { wordsOf } from "./echo";

/** A finished turn is sent this long after the last word, or sooner if the usual pause is shorter. */
const FINISHED_PAUSE_SECONDS = 1;
/** Shorter rests in a sentence are common while thinking, so nothing shows or sounds before. */
const UNFINISHED_PAUSE_SECONDS = 3;
const LONGEST_TIMEOUT_MS = 10_000;

type SpeechEndTrace = Omit<
  Extract<VoiceTraceEvent, { step: "speech-end" }>,
  "run" | "agent" | "step"
>;

/** One pause of the user, and what the end-of-speech model says about it. */
export class SpeechPause {
  /** Aborts the question once the user goes on talking. */
  readonly controller = new AbortController();
  /** Their last words are not recognized yet, so there is nothing to judge. */
  needsWords = true;
  private readonly since: number;
  private askedMs: number | undefined;
  private answeredMs: number | undefined;
  private answer: SpeechEndAnswer | undefined;
  /** What was recognized of the utterance when the model was asked. Only compared, never logged. */
  private judgedText = "";
  private wordsChanged: boolean | undefined;

  /** `utterance` is the stretch of speech before this pause. */
  constructor(
    readonly utterance: string,
    quietMs: number,
  ) {
    this.since = performance.now() - quietMs;
  }

  get verdict() {
    return this.answer && "verdict" in this.answer ? this.answer.verdict : undefined;
  }

  /**
   * How long this pause lasts, until the turn is sent or Cake starts waiting for its rest. Without a
   * verdict it is the usual one.
   */
  seconds(usual: number) {
    if (this.verdict === "finished") return Math.min(FINISHED_PAUSE_SECONDS, usual);
    if (this.verdict === "unfinished") return Math.max(UNFINISHED_PAUSE_SECONDS, usual);
    return usual;
  }

  /**
   * Undefined when nothing was said or the usual pause is over already. `words` are all that the
   * user said for the message, and `recognized` those of this utterance.
   */
  question(
    reply: string,
    words: string,
    recognized: string,
    usualSeconds: number,
  ): SpeechEndQuestion | undefined {
    const spoken = words.trim().slice(-SPEECH_END_SPOKEN_CHARACTERS);
    const elapsed = this.elapsed;
    const timeoutMs = Math.min(LONGEST_TIMEOUT_MS, Math.round(usualSeconds * 1_000 - elapsed));
    if (!spoken || timeoutMs < 1) return undefined;
    this.askedMs = elapsed;
    this.judgedText = recognized;
    return { reply: reply.trim().slice(-SPEECH_END_REPLY_CHARACTERS), spoken, timeoutMs };
  }

  answered(answer: SpeechEndAnswer | undefined) {
    this.answeredMs = this.elapsed;
    this.answer = answer;
  }

  /** The last recognition of the utterance, which is what gets sent. */
  finallyRecognized(text: string) {
    this.wordsChanged = wordsOf(text).join(" ") !== wordsOf(this.judgedText).join(" ");
  }

  /** What the voice log says about it, once it is over. Nothing if no model was asked. */
  trace(outcome: SpeechEndTrace["outcome"]): SpeechEndTrace | undefined {
    const { askedMs, answeredMs, answer, wordsChanged } = this;
    if (askedMs === undefined) return undefined;
    const judged = answer && "verdict" in answer ? answer : undefined;
    const problem = answer && "problem" in answer ? answer.problem : undefined;
    const unanswered = answeredMs === undefined ? "too-slow" : "failed";
    return {
      outcome,
      ...(judged ? { verdict: judged.verdict, ...judged.scores } : null),
      ...(judged || (outcome !== "sent" && !answer) ? null : { reason: problem ?? unanswered }),
      ...(wordsChanged === undefined ? null : { wordsChanged }),
      askedMs,
      ...(answeredMs === undefined ? null : { answeredMs }),
      elapsedMs: this.elapsed,
    };
  }

  private get elapsed() {
    return Math.max(0, Math.round(performance.now() - this.since));
  }
}
