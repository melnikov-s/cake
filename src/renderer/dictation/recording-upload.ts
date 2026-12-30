import { observable } from "r-state-tree";
import { framePackets } from "../../contracts/dictation/opus-packets";
import {
  MAX_APPENDED_PACKETS,
  MAX_RECORDED_PACKETS,
  RECORDED_PACKET_MS,
  RecordedDictationError,
  type RecordingProgress,
  type RecordingReport,
} from "../../contracts/dictation/recorded-dictation";
import type { TimedTranscript } from "../../contracts/dictation/dictation-data";
import { ClientError, type Client } from "../client/Client";
import type { HostConnection } from "../stores/context/HostConnectionContext";

/** Two seconds: small enough to keep up, large enough that the envelope stays cheap. */
const UPLOAD_PACKETS = 100;
const RETRY_AFTER_MS = 250;
/** The Mac answers every three seconds while it works. After this long the page says it does not. */
const QUIET_MS = 6_000;
/** Without an answer for this long, on a connection that works, the person decides. */
const UNANSWERED_MS = 45_000;
const CHECK_ANSWERS_MS = 1_000;
/** Times the Mac may lose the audio while it finishes, before the person has to decide. */
const MAX_RESTARTS = 3;

const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
};
const connectionLost = (error: unknown) =>
  error instanceof ClientError && error.kind === "transport";
/** Rejects once the signal aborts, for something that cannot be aborted itself. */
const unlessAborted = <Value>(promise: Promise<Value>, signal: AbortSignal) =>
  new Promise<Value>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
const lacksAudio = (error: unknown) =>
  error instanceof ClientError &&
  error.cause instanceof RecordedDictationError &&
  error.cause.code === "incomplete";

/** Sound recorded in the browser app, on its way to the Mac that turns it into words. */
export class RecordingUpload {
  readonly id = crypto.randomUUID();
  readonly counts = {
    sentBytes: 0,
    requests: 0,
    reconnects: 0,
    interruptions: 0,
    failures: 0,
  };
  /** Everything recorded. It leaves memory only with this recording. */
  private readonly packets: Uint8Array[] = [];
  private acknowledged = 0;
  /** Refused for another reason than the connection. Finishing tries again. */
  private refused = false;
  /** Its text was asked for, so a microphone that opens or closes late adds nothing. */
  private sealed = false;
  private uploading: Promise<void> | undefined;
  /** Ends requests that take too long, but not the recording. */
  private attempt: AbortController | undefined;
  private readonly answers = observable<{
    /** What the Mac last said it still does for the text. */
    progress: RecordingProgress | undefined;
    /** Time with a connection since the Mac last answered. */
    unansweredMs: number;
  }>({ progress: undefined, unansweredMs: 0 });

  constructor(
    private readonly props: {
      readonly client: Pick<Client["recordedDictation"], "append" | "finish" | "close">;
      readonly connection: HostConnection | undefined;
      /** Aborts when the recording is over. */
      readonly signal: AbortSignal;
      /** More sound is on its way, so a small rest can wait for it. */
      readonly listening: () => boolean;
      /** Asks when each word was spoken. */
      readonly wordTimes?: boolean;
      /** Fails without a connection for this long. Otherwise it waits for one. */
      readonly offlineLimitMs?: number;
    },
  ) {}

  get recordedMs() {
    return this.packets.length * RECORDED_PACKET_MS;
  }
  get full() {
    return this.packets.length >= MAX_RECORDED_PACKETS;
  }
  private get connected() {
    return this.props.connection?.connected ?? true;
  }
  /** What the text still waits for, as far as this page knows. */
  get waitingFor() {
    if (!this.connected) return "connection";
    return this.answers.unansweredMs >= QUIET_MS ? "mac" : this.answers.progress;
  }

  /** Whether the packet became part of the recording. */
  add(packet: Uint8Array) {
    if (this.sealed || this.full || this.props.signal.aborted) return false;
    this.packets.push(packet);
    return true;
  }

  /** One request at a time, so packets arrive in order. Failures surface when finishing. */
  upload() {
    const waiting = () => this.packets.length - this.acknowledged;
    const enough = () => {
      // The first request loads the speech model while the person starts to talk.
      if (this.counts.requests === 0) return true;
      // Finishing brings the end along instead of waiting for one more answer.
      if (this.sealed) return waiting() > MAX_APPENDED_PACKETS;
      return waiting() >= (this.props.listening() ? UPLOAD_PACKETS : 1);
    };
    if (this.uploading || this.refused || !enough()) return;
    this.uploading = (async () => {
      while (!this.props.signal.aborted && enough()) await this.uploadPart();
    })()
      .catch(() => void (this.refused = true))
      .finally(() => (this.uploading = undefined));
  }

  /** The words of everything recorded. After a failure it can be asked again. */
  async finish(): Promise<TimedTranscript> {
    this.sealed = true;
    const attempt = new AbortController();
    this.attempt = attempt;
    const stopWaiting = this.limitWaiting(attempt);
    try {
      return await this.recognized(attempt.signal);
    } catch (error) {
      if (attempt.signal.aborted) this.counts.failures += 1;
      throw error;
    } finally {
      stopWaiting();
      if (this.attempt === attempt) this.attempt = undefined;
    }
  }

  /** Tells Cake that the recording is over and how it went. */
  close(report: Omit<RecordingReport, keyof RecordingUpload["counts"]>, signal: AbortSignal) {
    if (!this.counts.requests) return;
    // Cake forgets the audio by itself when this cannot reach it.
    void this.props.client
      .close({ id: this.id, report: { ...report, ...this.counts } }, { signal })
      .catch(() => undefined);
  }

  private async recognized(signal: AbortSignal): Promise<TimedTranscript> {
    const missing = () => this.packets.length - this.acknowledged;
    for (let restarts = 0; ;) {
      while (missing() > MAX_APPENDED_PACKETS)
        await unlessAborted(this.uploading ?? this.uploadPart(), signal);
      try {
        const part = this.nextPart();
        const answer = await this.overConnection((requestSignal) => {
          this.counts.sentBytes += part.packets.length;
          return this.props.client.finish(
            {
              ...part,
              total: this.packets.length,
              ...(this.props.wordTimes && { wordTimes: true }),
            },
            { signal: requestSignal },
          );
        });
        if ("text" in answer) return answer;
        this.acknowledged = this.packets.length;
        this.answers.progress = answer.waitingFor;
      } catch (error) {
        if (!lacksAudio(error) || restarts >= MAX_RESTARTS) throw error;
        restarts += 1;
        this.acknowledged = 0;
      }
    }
  }

  /** The next packets that Cake has not confirmed. */
  private nextPart() {
    const offset = this.acknowledged;
    const packets = base64(framePackets(this.packets.slice(offset, offset + MAX_APPENDED_PACKETS)));
    return { id: this.id, offset, packets };
  }

  private async uploadPart() {
    const part = this.nextPart();
    const { received } = await this.overConnection((signal) => {
      this.counts.sentBytes += part.packets.length;
      return this.props.client.append(part, { signal });
    });
    // Fewer than before means Cake restarted: the missing part goes out again.
    this.acknowledged = Math.min(received, this.packets.length);
  }

  /** Repeats a request until it is answered. Cake accepts repeated parts. */
  private async overConnection<Value>(request: (signal: AbortSignal) => Promise<Value>) {
    const signal = this.attempt
      ? AbortSignal.any([this.props.signal, this.attempt.signal])
      : this.props.signal;
    for (;;) {
      try {
        this.counts.requests += 1;
        const answer = await request(signal);
        this.answers.unansweredMs = 0;
        return answer;
      } catch (error) {
        signal.throwIfAborted();
        if (!connectionLost(error)) {
          this.answers.unansweredMs = 0;
          this.counts.failures += 1;
          throw error;
        }
      }
      this.counts.reconnects += 1;
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
      await this.props.connection?.whenConnected(signal);
    }
  }

  /** Answers can wait behind a long chat on a slow connection, or never come. */
  private limitWaiting(attempt: AbortController) {
    this.answers.unansweredMs = 0;
    this.answers.progress = undefined;
    let offlineMs = 0;
    const timer = setInterval(() => {
      if (!this.connected) {
        offlineMs += CHECK_ANSWERS_MS;
        if (offlineMs >= (this.props.offlineLimitMs ?? Infinity))
          attempt.abort(
            new Error("Cake can't reach your Mac. Your recording is kept, so try again soon."),
          );
        return;
      }
      offlineMs = 0;
      this.answers.unansweredMs += CHECK_ANSWERS_MS;
      if (this.answers.unansweredMs >= UNANSWERED_MS)
        attempt.abort(new Error("Cake on your Mac did not answer."));
    }, CHECK_ANSWERS_MS);
    return () => clearInterval(timer);
  }
}
