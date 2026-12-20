import type { VoicePlayback } from "../../contracts/conversations/response-mode-reminders";
import type { VoiceTrace } from "./diagnostics";

/** One assistant response, retained only by the voice window while live. The
 * renderer may be synthesizing several phrases ahead of the playback cursor. */
export class VoiceReplyProgress {
  queued = 0;
  completed = 0;
  rendered = 0;
  interrupted = false;
  settled = false;
  constructor(
    readonly trace: VoiceTrace,
    readonly kind: VoicePlayback["kind"],
  ) {}

  phrase(text: string) {
    this.trace.output(this.kind, "firstPhrase");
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
