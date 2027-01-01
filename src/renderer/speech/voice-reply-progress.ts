import type { VoicePlayback } from "../../contracts/conversations/response-mode-reminders";
import type { VoiceSilenceReason } from "../../contracts/speech/voice-trace";
import type { VoiceTrace } from "./diagnostics";

/** One assistant response, retained only by the voice window while live. The
 * renderer may be synthesizing several phrases ahead of the playback cursor. */
export class VoiceReplyProgress {
  queued = 0;
  completed = 0;
  rendered = 0;
  interrupted = false;
  settled = false;
  readonly id = crypto.randomUUID();
  readonly startedAt = performance.now();
  characters = 0;
  background = false;
  /** Its place among the agent's messages, and how many of the user's came before it. */
  place = 0;
  question = 0;
  /** Its sound went to the speaker. */
  begun = false;
  /** What identifies it in the chat: the first thing it says. */
  line: string | undefined;
  /** The agent marked it as a result from the start. */
  result = false;
  /** A short line is spoken in place of text that cannot be read aloud. */
  substituted = false;
  /** Why the rest of it stays silent, once known. */
  reason: VoiceSilenceReason | undefined;
  /** Its one outcome is recorded. */
  finished = false;
  constructor(
    readonly trace: VoiceTrace,
    public kind: VoicePlayback["kind"],
  ) {}

  get played() {
    return this.settled && this.completed >= this.queued;
  }
  get outcome() {
    if (!this.reason) return "spoken";
    return this.rendered || this.completed ? "partly-spoken" : "silent";
  }

  phrase(text: string) {
    this.trace.output(this.kind, "firstPhrase");
    this.line ??= text;
    return { text, reply: this, number: ++this.queued };
  }

  observation(busy: boolean): VoicePlayback {
    const partial = this.rendered > this.completed;
    const status = this.interrupted
      ? "interrupted"
      : this.completed < this.queued && partial
        ? "playing"
        : busy || !this.settled
          ? "working"
          : this.completed && this.completed === this.queued
            ? "completed"
            : "unknown";
    return { status, kind: this.kind, phrases: Math.min(this.completed, 99999), partial };
  }
}

export type VoicePhrase = ReturnType<VoiceReplyProgress["phrase"]>;
