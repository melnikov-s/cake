import { framePackets } from "../../contracts/dictation/opus-packets";
import {
  MAX_APPENDED_PACKETS,
  RecordedDictationError,
} from "../../contracts/dictation/recorded-dictation";
import type { SpeechDetectionThresholds } from "../../contracts/dictation/dictation-data";
import {
  DETECTOR_FRAME_SAMPLES,
  KEPT_SOUND_SAMPLES,
  STREAM_STEP_SAMPLES,
  type RecognizeInput,
} from "../../contracts/speech/voice-mode-data";
import { ClientError, type Client } from "../client/Client";
import { base64 } from "../dictation/base64";
import type { ActiveOpusRecorder, OpusRecorder } from "../dictation/opus-recorder";
import { SpeechCaptureBacklogError } from "../dictation/speech-capture";
import type { HostConnection } from "../stores/context/HostConnectionContext";
import type { Hearing, HearingEvents, StreamedSound } from "./hearing";

const PACKET_SAMPLES = 320;
const STEP_PACKETS = STREAM_STEP_SAMPLES / PACKET_SAMPLES;
const KEPT_PACKETS = KEPT_SOUND_SAMPLES / PACKET_SAMPLES;
const RETRY_AFTER_MS = 250;
/** Times the Mac may lose the sound before voice mode gives up. */
const MAX_RESTARTS = 3;

type VoiceClient = Pick<Client["voiceMode"], "listen" | "recognize">;

const lacksSound = (error: unknown) =>
  error instanceof ClientError &&
  error.cause instanceof RecordedDictationError &&
  error.cause.code === "incomplete";
/** Permission does not come back by itself. Everything else can be a call or another app. */
const refused = new Set(["NotAllowedError", "SecurityError", "NotFoundError"]);

/** iOS gives no microphone to a page that nobody sees. */
const pageVisible = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!signal.aborted && document.visibilityState === "hidden") return;
      document.removeEventListener("visibilitychange", check);
      signal.removeEventListener("abort", check);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    document.addEventListener("visibilitychange", check);
    signal.addEventListener("abort", check);
    check();
  });

/**
 * The sound of one open microphone, on its way to the Mac. It keeps the last minute, so that a
 * lost connection or a restarted Cake loses no word.
 */
class SoundStream {
  private readonly id = crypto.randomUUID();
  private readonly packets: Uint8Array[] = [];
  /** Packets that were dropped from the beginning. */
  private dropped = 0;
  private received = 0;
  private judged = 0;
  private uploading: Promise<void> | undefined;
  private readonly waiting = new Set<() => void>();
  private listener: { events: HearingEvents; thresholds: SpeechDetectionThresholds } | undefined;
  private answered = false;
  private others = 0;
  /** The Mac has heard speech and does not know yet whose it is. */
  undecided = false;
  private failure: { readonly error: unknown } | undefined;
  private readonly ending = Promise.withResolvers<void>();
  private ended = false;

  constructor(
    private readonly client: VoiceClient,
    private readonly connection: HostConnection | undefined,
    /** Aborts with the page. */
    private readonly page: AbortSignal,
  ) {}

  private get end() {
    return (this.dropped + this.packets.length) * PACKET_SAMPLES;
  }

  add(packet: Uint8Array, arrival: number) {
    this.packets.push(packet);
    this.listener?.events.heard(PACKET_SAMPLES, arrival);
    if (this.packets.length > KEPT_PACKETS) {
      this.packets.splice(0, STEP_PACKETS);
      this.dropped += STEP_PACKETS;
      const start = this.dropped * PACKET_SAMPLES;
      this.received = Math.max(this.received, start);
      if (this.judged < start) {
        // While the speech model loads nobody expects to be heard yet.
        if (this.answered)
          return this.fail(new SpeechCaptureBacklogError(KEPT_SOUND_SAMPLES / 16_000));
        this.judged = start;
      }
    }
    this.upload();
  }
  delivered(samples: Float32Array) {
    this.listener?.events.delivered(samples);
  }
  level(level: number) {
    this.listener?.events.level(level);
  }
  /** The microphone has delivered its last sound. `alone`: nobody asked it to stop. */
  close(alone = false) {
    if (this.ended) return;
    this.ended = true;
    this.ending.resolve();
    this.upload();
    if (alone) this.listener?.events.ended();
  }

  /** Judges the sound from its beginning. Settles once the Mac listens. */
  async listen(events: HearingEvents, thresholds: SpeechDetectionThresholds, signal: AbortSignal) {
    this.listener = { events, thresholds };
    if (this.ended) return events.ended();
    await this.until(() => this.answered, signal);
  }
  /** Nobody waits for verdicts any more. What has no words yet can still get them. */
  leave() {
    this.listener = undefined;
  }
  /** Sound that has no verdict yet. Its end moves until the microphone is closed. */
  unheard(): StreamedSound {
    const { judged } = this;
    const length = () => Math.max(0, this.end - judged);
    return {
      source: this,
      from: judged,
      get length() {
        return length();
      },
    };
  }

  /** The words between these places, once the Mac has the sound. */
  async words(
    request: Omit<RecognizeInput, "id" | "to">,
    sound: readonly StreamedSound[],
    to: number,
    signal: AbortSignal,
  ) {
    // The last sound is still in the compression when the user mutes.
    if (request.final && !this.listener) await this.ending.promise;
    const end = Math.max(to, ...sound.map(({ from, length }) => from + length));
    for (let restarts = 0; ; restarts += 1) {
      await this.until(() => this.received >= end, signal);
      try {
        return await this.overConnection(signal, () =>
          this.client.recognize({ ...request, id: this.id, to: end }, { signal }),
        );
      } catch (error) {
        if (!lacksSound(error) || restarts >= MAX_RESTARTS) throw error;
        this.sendAgain();
      }
    }
  }

  private async until(done: () => boolean, signal: AbortSignal) {
    while (!done()) {
      if (this.failure) throw this.failure.error;
      signal.throwIfAborted();
      const { promise, resolve } = Promise.withResolvers<void>();
      this.waiting.add(resolve);
      signal.addEventListener("abort", () => resolve(), { once: true });
      this.upload();
      await promise;
      this.waiting.delete(resolve);
    }
  }
  /** Cake restarted and lost the sound, so it gets everything that is still here. */
  private sendAgain() {
    this.received = this.dropped * PACKET_SAMPLES;
  }
  private get due() {
    if (this.failure || this.page.aborted) return false;
    if (this.listener && !this.answered) return true;
    if (!this.listener || this.ended) return this.waiting.size > 0 && this.received < this.end;
    // One request for each frame that is complete.
    const frames = (position: number) => Math.floor(position / DETECTOR_FRAME_SAMPLES);
    return frames(this.end) > frames(this.received);
  }
  private upload() {
    if (this.uploading || !this.due) return;
    this.uploading = (async () => {
      while (this.due) await this.uploadPart();
    })()
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        this.uploading = undefined;
        this.upload();
      });
  }
  private async uploadPart() {
    const offset = this.received;
    const first = offset / PACKET_SAMPLES - this.dropped;
    const packets = base64(framePackets(this.packets.slice(first, first + MAX_APPENDED_PACKETS)));
    const thresholds = this.listener?.thresholds;
    const answer = await this.overConnection(this.page, () =>
      this.client.listen(
        { id: this.id, offset, packets, judged: this.judged, ...(thresholds && { thresholds }) },
        { signal: this.page },
      ),
    );
    if (answer.received < offset) this.sendAgain();
    else this.received = Math.max(this.received, answer.received);
    this.answered = true;
    this.undecided = answer.undecided === true;
    const { others = 0 } = answer;
    if (others > this.others)
      this.listener?.events.others((others - this.others) * DETECTOR_FRAME_SAMPLES);
    this.others = others;
    for (const [index, speech] of answer.speech.entries()) {
      const from = answer.from + index * DETECTOR_FRAME_SAMPLES;
      // The Mac judges again what it gets again.
      if (from < this.judged || !this.listener) continue;
      this.judged = from + DETECTOR_FRAME_SAMPLES;
      const sound = { source: this, from, length: DETECTOR_FRAME_SAMPLES };
      this.listener.events.audio(sound, speech);
    }
    this.wake();
  }
  private wake() {
    for (const resolve of this.waiting) resolve();
  }
  private fail(error: unknown) {
    if (this.page.aborted) return;
    this.failure = { error };
    const events = this.listener?.events;
    this.leave();
    this.wake();
    if (this.answered) events?.failed(error);
  }

  /** Repeats a request until it is answered. The Mac accepts repeated ones. */
  private async overConnection<Value>(signal: AbortSignal, request: () => Promise<Value>) {
    for (;;) {
      try {
        await this.connection?.whenConnected(signal);
        return await request();
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ClientError && error.kind === "transport")) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    }
  }
}

/**
 * The microphone of this page. iOS lets a page play sound only while it records, so a mute leaves the
 * microphone on and deaf. Each time that voice mode listens, the sound goes to another stream.
 */
class PageMicrophone {
  private stream: SoundStream | undefined;
  private recorder: ActiveOpusRecorder | undefined;
  private pausing: Promise<unknown> = Promise.resolve();
  private closed = false;
  private resting = false;

  constructor(private readonly newStream: () => SoundStream) {}

  get rests() {
    return this.resting && !this.closed;
  }
  async open(recorder: OpusRecorder, signal: AbortSignal) {
    const stream = (this.stream = this.newStream());
    try {
      this.recorder = await recorder.start(
        {
          delivered: (samples) => this.stream?.delivered(samples),
          packet: (packet, arrival) => this.stream?.add(packet, arrival),
          level: (level) => this.stream?.level(level),
          interrupted: () => {
            this.closed = true;
            this.stream?.close(true);
          },
        },
        signal,
      );
    } catch (error) {
      this.closed = true;
      stream.close();
      throw error;
    }
  }
  /** Where the sound goes from now on. Undefined if the microphone was taken away meanwhile. */
  async hear(signal: AbortSignal): Promise<SoundStream | undefined> {
    if (!this.resting) return this.stream;
    this.resting = false;
    await this.pausing;
    signal.throwIfAborted();
    if (this.closed) return undefined;
    this.stream = this.newStream();
    this.recorder?.resume();
    return this.stream;
  }
  rest() {
    if (this.resting || this.closed) return;
    this.resting = true;
    const { stream } = this;
    this.pausing = this.pausing
      .then(() => this.recorder?.pause())
      .catch(() => undefined)
      .then(() => stream?.close());
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    const { stream } = this;
    void this.recorder?.stop().finally(() => stream?.close());
  }
}

/** A page of the browser app has only the microphone. The Mac judges and recognizes the sound. */
export const remoteHearing = ({
  client,
  connection,
  recorder,
  page,
}: {
  client: VoiceClient;
  connection: HostConnection | undefined;
  recorder: () => OpusRecorder;
  /** Aborts with the page. */
  page: AbortSignal;
}): Hearing => {
  /** Opened in the user's tap, before voice mode listens. */
  let early:
    | { readonly opening: Promise<PageMicrophone>; readonly abort: AbortController }
    | undefined;
  /** The one that voice mode listens to, or last listened to. */
  let current: PageMicrophone | undefined;
  const utterances = new Map<string, { stream: SoundStream; start: number; to: number }>();

  const openMicrophone = async (signal: AbortSignal): Promise<PageMicrophone> => {
    const problem = recorder().problem();
    if (problem) throw new Error(problem);
    if (document.visibilityState === "hidden") await pageVisible(signal);
    const microphone = new PageMicrophone(() => new SoundStream(client, connection, page));
    try {
      await microphone.open(recorder(), signal);
      return microphone;
    } catch (error) {
      signal.throwIfAborted();
      const cause = error instanceof Error ? error.cause : undefined;
      if (!(cause instanceof DOMException) || refused.has(cause.name)) throw error;
      throw new DOMException(error instanceof Error ? error.message : "", "NotReadableError");
    }
  };
  /** Opens one that outlives `signal`, which ends with the listening. */
  const openForListening = async (signal: AbortSignal) => {
    const abort = new AbortController();
    const cancel = () => abort.abort(signal.reason);
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await openMicrophone(AbortSignal.any([abort.signal, page]));
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
  const release = async () => {
    const waiting = early;
    early = undefined;
    current?.close();
    waiting?.abort.abort();
    await waiting?.opening.then(
      (microphone) => microphone.close(),
      () => undefined,
    );
  };

  return {
    backlogSamples: KEPT_SOUND_SAMPLES,
    async prepare() {
      const previous = release();
      const abort = new AbortController();
      early = { opening: openMicrophone(AbortSignal.any([abort.signal, page])), abort };
      await previous;
      await early?.opening;
    },
    release,
    closeMicrophone: () => current?.close(),
    async open(events, thresholds, signal) {
      const waiting = early;
      early = undefined;
      let microphone = current?.rests ? current : undefined;
      let stream: SoundStream | undefined;
      let open = true;
      const end = (rest: boolean) => {
        if (!open) return;
        open = false;
        signal.removeEventListener("abort", stop);
        stream?.leave();
        if (rest) microphone?.rest();
        else microphone?.close();
      };
      // Muted again before the Mac listens. The voice may still be speaking.
      const rested = microphone !== undefined;
      const stop = () => end(rested && signal.aborted);
      signal.addEventListener("abort", stop, { once: true });
      try {
        stream = await microphone?.hear(signal);
        if (!stream) {
          current = microphone = await (waiting?.opening ?? openForListening(signal));
          stream = await microphone.hear(signal);
        }
        signal.throwIfAborted();
        await stream!.listen(events, thresholds, signal);
        signal.throwIfAborted();
      } catch (error) {
        if (open) stop();
        // It opened after nobody waited for it any more.
        else if (!rested) microphone?.close();
        throw error;
      }
      const sound = stream!;
      return {
        stop,
        finish: async () => stop(),
        get unheard() {
          return sound.unheard().length;
        },
        get undecided() {
          return sound.undecided;
        },
        takeUnheard(rest = false) {
          const unheard = sound.unheard();
          end(rest);
          return [unheard];
        },
      };
    },
    async recognize({ utteranceId, sound, final, flush, wordTimes }, options) {
      const signal = options?.signal ? AbortSignal.any([options.signal, page]) : page;
      const streamed = sound.filter(
        (part): part is StreamedSound => !(part instanceof Float32Array),
      );
      const source = streamed[0]?.source;
      let utterance = utterances.get(utteranceId);
      if (!utterance && source instanceof SoundStream)
        utterance = { stream: source, start: streamed[0]!.from, to: streamed[0]!.from };
      // Nothing of it was worth recognizing.
      if (!utterance) return { text: "" };
      if (final) utterances.delete(utteranceId);
      else utterances.set(utteranceId, utterance);
      const { stream, start, to } = utterance;
      utterance.to = Math.max(to, ...streamed.map(({ from, length }) => from + length));
      return stream.words(
        { utteranceId, start, final, ...(flush && { flush }), ...(wordTimes && { wordTimes }) },
        streamed,
        to,
        signal,
      );
    },
  };
};
