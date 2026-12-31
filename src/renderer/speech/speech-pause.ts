import {
  SPEECH_END_REPLY_CHARACTERS,
  SPEECH_END_SPOKEN_CHARACTERS,
  type SpeechEndAnswer,
  type SpeechEndQuestion,
} from "../../contracts/dictation/speech-end";
import type { VoiceTraceEvent } from "../../contracts/speech/voice-trace";
import type { SpeechInputPreferences } from "../../utils/speech-input-settings";

/** A finished turn is sent this long after the last word, or sooner if the usual pause is shorter. */
export const FINISHED_PAUSE_SECONDS = 1;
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

  /** How long this pause may last. Without a verdict it is the usual one. */
  seconds({
    sendPauseSeconds,
    unfinishedWaitSeconds,
  }: Pick<SpeechInputPreferences, "sendPauseSeconds" | "unfinishedWaitSeconds">) {
    if (this.verdict === "finished") return Math.min(FINISHED_PAUSE_SECONDS, sendPauseSeconds);
    if (this.verdict === "unfinished") return Math.max(unfinishedWaitSeconds, sendPauseSeconds);
    return sendPauseSeconds;
  }

  /** Undefined when nothing was said or the usual pause is over already. */
  question(reply: string, words: string, usualSeconds: number): SpeechEndQuestion | undefined {
    const spoken = words.trim().slice(-SPEECH_END_SPOKEN_CHARACTERS);
    const elapsed = this.elapsed;
    const timeoutMs = Math.min(LONGEST_TIMEOUT_MS, Math.round(usualSeconds * 1_000 - elapsed));
    if (!spoken || timeoutMs < 1) return undefined;
    this.askedMs = elapsed;
    return { reply: reply.trim().slice(-SPEECH_END_REPLY_CHARACTERS), spoken, timeoutMs };
  }

  answered(answer: SpeechEndAnswer | undefined) {
    this.answeredMs = this.elapsed;
    this.answer = answer;
  }

  /** What the voice log says about it, once it is over. Nothing if no model was asked. */
  trace(outcome: SpeechEndTrace["outcome"]): SpeechEndTrace | undefined {
    const { askedMs, answeredMs, answer } = this;
    if (askedMs === undefined) return undefined;
    const judged = answer && "verdict" in answer ? answer : undefined;
    const problem = answer && "problem" in answer ? answer.problem : undefined;
    const unanswered = answeredMs === undefined ? "too-slow" : "failed";
    return {
      outcome,
      ...(judged ? { verdict: judged.verdict } : null),
      ...(judged && judged.probability !== null ? { probability: judged.probability } : null),
      ...(judged || (outcome !== "sent" && !answer) ? null : { reason: problem ?? unanswered }),
      askedMs,
      ...(answeredMs === undefined ? null : { answeredMs }),
      elapsedMs: this.elapsed,
    };
  }

  private get elapsed() {
    return Math.max(0, Math.round(performance.now() - this.since));
  }
}
