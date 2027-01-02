import { KEPT_SOUND_SAMPLES } from "../../contracts/speech/voice-mode-data";
import type { ActiveOpusRecorder, OpusRecorder } from "../dictation/opus-recorder";
import type { HostConnection } from "../stores/context/HostConnectionContext";
import type { Hearing } from "./hearing";
import { SoundStream, streamRecognizer, type StreamClient } from "./sound-stream";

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
  client: StreamClient;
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
    recognize: streamRecognizer(page),
  };
};
