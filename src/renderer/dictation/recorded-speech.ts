import { observable } from "r-state-tree";
import {
  MAX_RECORDED_PACKETS,
  RECORDED_PACKET_MS,
  type RecordingReport,
} from "../../contracts/dictation/recorded-dictation";
import type {
  SpeechRecognitionSettings,
  TimedTranscript,
} from "../../contracts/dictation/dictation-data";
import { KEPT_SOUND_SAMPLES } from "../../contracts/speech/voice-mode-data";
import { ClientError, type Client } from "../client/Client";
import type { StreamedSound } from "../speech/hearing";
import {
  PACKET_SAMPLES,
  SoundStream,
  streamRecognizer,
  type StreamClient,
} from "../speech/sound-stream";
import { Stretches, type Said } from "../speech/stretches";
import type { HostConnection } from "../stores/context/HostConnectionContext";

/** The Mac keeps a minute, and so much of it may wait for its words. */
const AHEAD_SAMPLES = KEPT_SOUND_SAMPLES - 160_000;
/** A stretch must fit into that, also if somebody talks without a pause. */
const LONGEST_STRETCH_SAMPLES = 36 * 16_000;
/** A Mac that has not answered for this long is slow, and the page says so. */
const QUIET_MS = 6_000;
/** Without an answer for this long, on a connection that works, the person decides. */
const UNANSWERED_MS = 45_000;
const CHECK_ANSWERS_MS = 1_000;

export interface RecordedSpeechProps {
  readonly client: {
    readonly voice: StreamClient;
    readonly report: Client["recordedDictation"]["report"];
  };
  readonly connection: HostConnection | undefined;
  readonly settings: () => SpeechRecognitionSettings;
  /** Aborts when the recording is over. */
  readonly signal: AbortSignal;
  /** Also tells when each word was spoken. */
  readonly wordTimes?: boolean;
  /** Finishing fails without a connection for this long. Otherwise it waits for one. */
  readonly offlineLimitMs?: number;
}

/** One attempt to hear the recording, from `start` on. */
interface Attempt {
  readonly stream: SoundStream;
  readonly stretches: Stretches<StreamedSound>;
  /** The packets before it have their words. */
  readonly start: number;
  /** How many packets of the recording it was given. */
  given: number;
  readonly abort: AbortController;
  readonly complete: PromiseWithResolvers<void>;
  recognizing?: Promise<void>;
  failed: boolean;
}

/**
 * Speech recorded in the browser app, and its words. It is heard as in voice mode. But nobody has to
 * be there to listen: everything recorded stays here until the recording is over, so a lost
 * connection or a failure loses nothing, and the Mac gets the sound as fast as it can read it.
 */
export class RecordedSpeech {
  readonly id = crypto.randomUUID();
  readonly counts = {
    sentBytes: 0,
    requests: 0,
    reconnects: 0,
    interruptions: 0,
    failures: 0,
  };
  private readonly packets: Uint8Array[] = [];
  /** Its text was asked for, so a microphone that opens or closes late adds nothing. */
  private sealed = false;
  private attempt: Attempt;
  /** Everything recognized so far. */
  transcript: TimedTranscript = { text: "" };
  /** Whose words these are. Null is everyone, and missing is not known yet. */
  private voices: string | null | undefined;
  private readonly answers = observable<{
    modelLoads: boolean;
    /** Time with a connection since the Mac last answered. */
    unansweredMs: number;
  }>({ modelLoads: false, unansweredMs: 0 });

  constructor(private readonly props: RecordedSpeechProps) {
    // The first request loads the speech model while the person starts to talk.
    this.attempt = this.listen(0);
  }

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
    if (this.answers.unansweredMs >= QUIET_MS) return "mac";
    return this.answers.modelLoads ? "model" : "words";
  }

  /** Whether the packet became part of the recording. */
  add(packet: Uint8Array) {
    if (this.sealed || this.full || this.props.signal.aborted) return false;
    this.packets.push(packet);
    this.give(this.attempt);
    return true;
  }

  /** The words of everything recorded. After a failure it can be asked again. */
  async finish(): Promise<TimedTranscript> {
    this.sealed = true;
    if (this.attempt.failed) this.startOver();
    const stopWaiting = this.limitWaiting();
    try {
      for (;;) {
        const { attempt } = this;
        try {
          await this.hearAll(attempt);
          return this.transcript;
        } catch (error) {
          // Other voices count now, so it is heard again.
          if (this.attempt !== attempt && !this.props.signal.aborted) continue;
          this.fail(attempt, error);
          throw error;
        }
      }
    } finally {
      stopWaiting();
    }
  }

  /** Tells Cake that the recording is over and how it went. */
  close(report: Omit<RecordingReport, keyof RecordedSpeech["counts"]>, signal: AbortSignal) {
    this.attempt.abort.abort();
    if (!this.counts.requests) return;
    void this.props.client
      .report({ id: this.id, report: { ...report, ...this.counts } }, { signal })
      .catch(() => undefined);
  }

  private listen(start: number, before?: Said): Attempt {
    const abort = new AbortController();
    const signal = AbortSignal.any([this.props.signal, abort.signal]);
    const stream = new SoundStream(
      this.countedClient(abort.signal),
      { whenConnected: (until = signal) => this.reconnected(until) },
      signal,
    );
    const recognize = streamRecognizer(signal);
    const stretches = new Stretches<StreamedSound>({
      settings: this.props.settings,
      recognize: (request) => recognize({ ...request, wordTimes: this.props.wordTimes === true }),
      place: (sound) => start * PACKET_SAMPLES + sound.from,
      longest: LONGEST_STRETCH_SAMPLES,
      ...(before && { before }),
    });
    const attempt: Attempt = {
      stream,
      stretches,
      start,
      given: start,
      abort,
      complete: Promise.withResolvers(),
      failed: false,
    };
    attempt.complete.promise.catch(() => undefined);
    signal.addEventListener("abort", () => attempt.complete.reject(signal.reason), { once: true });
    const failed = (error: unknown) => this.fail(attempt, error);
    void stream
      .listen(
        {
          audio: (sound, speech) => {
            if ("source" in sound) stretches.hear(sound, speech);
            this.give(attempt);
            void this.readWords(attempt);
          },
          failed,
          others: () => undefined,
          heard: () => undefined,
          delivered: () => undefined,
          level: () => undefined,
          ended: () => undefined,
        },
        this.props.settings().thresholds,
        signal,
      )
      .catch(failed);
    return attempt;
  }

  /** Passes on what was recorded, but never more than the Mac can keep. */
  private give(attempt: Attempt) {
    if (this.attempt !== attempt || attempt.failed) return;
    const { stream } = attempt;
    const end = this.neededFrom(attempt) + AHEAD_SAMPLES;
    while (
      attempt.given < this.packets.length &&
      (attempt.given - attempt.start) * PACKET_SAMPLES < end
    )
      stream.add(this.packets[attempt.given++]!, 0);
    if (this.sealed && attempt.given === this.packets.length) {
      stream.close();
      attempt.complete.resolve();
    }
  }
  /** Where the sound begins that has no final words yet, in the stream. */
  private neededFrom({ stream, stretches }: Attempt) {
    return (stretches.needed ?? stream.unheard()).from;
  }

  private readWords(attempt: Attempt) {
    return (attempt.recognizing ??= (async () => {
      // A failed request took its sound along, so only another attempt can go on.
      while (!attempt.failed) {
        const heard = await attempt.stretches.next();
        if (!heard || this.attempt !== attempt) return;
        this.show(heard.said);
        this.give(attempt);
      }
    })()
      .catch((error: unknown) => this.fail(attempt, error))
      .finally(() => (attempt.recognizing = undefined)));
  }

  private show({ text, words }: Said) {
    this.transcript = { text, ...(this.props.wordTimes && words && { words }) };
  }

  private async hearAll(attempt: Attempt) {
    const { stream, stretches, abort } = attempt;
    this.give(attempt);
    await attempt.complete.promise;
    await stream.judgedAll(abort.signal);
    abort.signal.throwIfAborted();
    // The last part of a frame. Recognition also checks whose voice it is.
    const rest = stream.unheard();
    stream.leave();
    if (rest.length)
      stretches.hear(
        { source: stream, from: rest.from, length: rest.length },
        stream.undecided || stretches.speaking,
      );
    stretches.finish();
    while (attempt.recognizing) await attempt.recognizing;
    await this.readWords(attempt);
    abort.signal.throwIfAborted();
  }

  private fail(attempt: Attempt, error: unknown) {
    if (this.attempt !== attempt || attempt.failed || this.props.signal.aborted) return;
    attempt.failed = true;
    this.counts.failures += 1;
    attempt.abort.abort(error);
  }
  /** Hears again what has no final words yet, or everything if other voices count now. */
  private startOver(everything = false) {
    const { attempt } = this;
    const start = attempt.start + Math.floor(this.neededFrom(attempt) / PACKET_SAMPLES);
    const { said } = attempt.stretches;
    attempt.stretches.drop();
    attempt.stream.leave();
    this.attempt = everything ? this.listen(0) : this.listen(start, said);
    this.show(this.attempt.stretches.said);
    attempt.abort.abort();
    this.give(this.attempt);
  }

  /** Watches the answers of the Mac for everything that the person and the log should know. */
  private countedClient(attempt: AbortSignal): StreamClient {
    const counted = async <Value>(packets: string, request: Promise<Value>) => {
      this.counts.requests += 1;
      this.counts.sentBytes += packets.length;
      try {
        const answer = await request;
        this.answers.unansweredMs = 0;
        return answer;
      } catch (error) {
        if (!(error instanceof ClientError && error.kind === "transport"))
          this.answers.unansweredMs = 0;
        else if (this.connected) this.counts.reconnects += 1;
        throw error;
      }
    };
    const { voice } = this.props.client;
    return {
      listen: async (input, options) => {
        const answer = await counted(input.packets, voice.listen(input, options));
        if (attempt.aborted) return answer;
        this.answers.modelLoads = answer.waitingFor === "model";
        if (!answer.waitingFor && input.thresholds) {
          const voices = answer.voices ?? null;
          const changed = this.voices !== undefined && voices !== this.voices;
          this.voices = voices;
          if (changed) this.startOver(true);
        }
        return answer;
      },
      recognize: (input, options) => counted("", voice.recognize(input, options)),
    };
  }

  private async reconnected(signal: AbortSignal) {
    if (this.connected) return;
    this.counts.reconnects += 1;
    await this.props.connection?.whenConnected(signal);
  }

  /** Answers can wait behind a long chat on a slow connection, or never come. */
  private limitWaiting() {
    this.answers.unansweredMs = 0;
    let offlineMs = 0;
    const timer = setInterval(() => {
      if (!this.connected) {
        offlineMs += CHECK_ANSWERS_MS;
        if (offlineMs >= (this.props.offlineLimitMs ?? Infinity))
          this.fail(
            this.attempt,
            new Error("Cake can't reach your Mac. Your recording is kept, so try again soon."),
          );
        return;
      }
      offlineMs = 0;
      this.answers.unansweredMs += CHECK_ANSWERS_MS;
      if (this.answers.unansweredMs >= UNANSWERED_MS)
        this.fail(this.attempt, new Error("Cake on your Mac did not answer."));
    }, CHECK_ANSWERS_MS);
    return () => clearInterval(timer);
  }
}
