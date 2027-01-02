import {
  RECORDED_BITS_PER_SECOND,
  RECORDED_PACKET_MS,
  RECORDED_SAMPLE_RATE,
} from "../../contracts/dictation/recorded-dictation";
import workletUrl from "./pcm-worklet.js?url";

export interface OpusRecorderEvents {
  /** Local microphone diagnostics, before compression. */
  delivered?(samples: Float32Array): void;
  /** One compressed packet of 20 ms. `arrival` is when its last sample reached the page. */
  packet(packet: Uint8Array, arrival: number): void;
  /** Loudness of the last 100 ms, from 0 to 1. */
  level(level: number): void;
  /** The microphone stopped by itself. Everything it heard before has been delivered. */
  interrupted(message: string): void;
}
export interface ActiveOpusRecorder {
  /** Closes the microphone after delivering everything it heard. */
  stop(): Promise<void>;
  /**
   * Hears nothing until `resume`, after delivering everything it heard before. The microphone stays
   * open: iOS lets a page play sound only while it records.
   */
  pause(): Promise<void>;
  resume(): void;
}
export interface OpusRecorder {
  /** Why this browser cannot record. */
  problem(): string | undefined;
  /** Call it directly from a tap: iOS opens the microphone only then. */
  start(events: OpusRecorderEvents, signal: AbortSignal): Promise<ActiveOpusRecorder>;
}

const PACKET_SAMPLES = (RECORDED_SAMPLE_RATE / 1_000) * RECORDED_PACKET_MS;
const LEVEL_SAMPLES = RECORDED_SAMPLE_RATE / 10;
/** iOS mutes the microphone for a call or a locked screen. A shorter gap is not worth a stop. */
const MUTED_MS = 1_000;
const SILENT_MICROPHONE_MS = 3_000;

/** The person may first have to answer a question about the microphone. */
const PERMISSION_MS = 30_000;
/** iOS can leave each of these unanswered while something else holds the audio. */
const AUDIO_STEP_MS = 5_000;
const ENCODER_FLUSH_MS = 1_000;

const config: AudioEncoderConfig = {
  codec: "opus",
  sampleRate: RECORDED_SAMPLE_RATE,
  numberOfChannels: 1,
  bitrate: RECORDED_BITS_PER_SECOND,
  opus: { frameDuration: RECORDED_PACKET_MS * 1000 },
};

const unsupported =
  "This browser can't record for dictation. On an iPhone it needs iOS 26 or later.";
const interruption = {
  ended: "The microphone was turned off. Your recording is kept.",
  muted: "Another app, a call or the locked screen took the microphone. Your recording is kept.",
  silent: "The microphone stopped sending sound. Your recording is kept.",
  encoder: "The browser stopped recording. Everything up to here is kept.",
};

const startProblem = (error: unknown) => {
  const name = error instanceof DOMException ? error.name : undefined;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Cake has no access to the microphone. Try again and allow it, or allow it for this site in your browser's settings.";
  if (name === "NotFoundError") return "No microphone was found.";
  return "The microphone didn't start. A call or another app may be using it.";
};

/** Fails instead of waiting for something the browser may never answer. */
const within = async <Value>(milliseconds: number, step: Promise<Value>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new DOMException("The browser did not answer", "TimeoutError")),
      milliseconds,
    );
  });
  return Promise.race([step, late]).finally(() => clearTimeout(timer));
};

/** Speech sits between about -60 and -10 dB. */
const loudness = (samples: Float32Array) => {
  const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
  return Math.max(0, Math.min(1, (10 * Math.log10(power + 1e-9) + 60) / 50));
};

/** Keeps the screen on, because a locked iPhone takes the microphone away. */
const keepScreenOn = () => {
  let released = false;
  let lock: WakeLockSentinel | undefined;
  void navigator.wakeLock?.request("screen").then(
    (granted) => {
      if (released) void granted.release();
      else lock = granted;
    },
    () => undefined,
  );
  return () => {
    released = true;
    void lock?.release();
  };
};

export const opusRecorder: OpusRecorder = {
  problem() {
    if (!window.isSecureContext || !navigator.mediaDevices)
      return "Browsers share the microphone only over HTTPS. Open Cake at its HTTPS address.";
    if (!("AudioEncoder" in window) || !("AudioWorkletNode" in window)) return unsupported;
    return undefined;
  },

  async start(events, signal) {
    const cleanup: Array<() => void> = [];
    const release = () => {
      for (const run of cleanup.splice(0)) run();
    };
    try {
      // First of all: iOS counts the tap for the microphone, and lets a page that records play
      // audio, which the context below needs.
      const opening = navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      // Also closes a microphone that was allowed after nobody waited for it any more.
      let released = false;
      cleanup.push(() => (released = true));
      void opening.then(
        (late) => released && late.getTracks().forEach((track) => track.stop()),
        () => undefined,
      );
      const stream = await within(PERMISSION_MS, opening);
      const track = stream.getAudioTracks()[0]!;
      cleanup.push(() => track.stop());
      signal.throwIfAborted();
      const { supported } = await within(AUDIO_STEP_MS, AudioEncoder.isConfigSupported(config));
      if (!supported) throw new Error(unsupported);
      const context = new AudioContext({ sampleRate: RECORDED_SAMPLE_RATE });
      cleanup.push(() => void context.close());
      await within(AUDIO_STEP_MS, context.audioWorklet.addModule(workletUrl));

      let stopping: Promise<void> | undefined;
      let encodedSamples = 0;
      let collected = 0;
      // Silence counts only once it started.
      let heardAt = Infinity;
      /** Blocks on their way through the compression, which answers late and in its own steps. */
      const blocks: { readonly end: number; readonly arrival: number }[] = [];
      let packedSamples = 0;
      let paused = false;
      const firstSound = Promise.withResolvers<void>();
      const block = new Float32Array(LEVEL_SAMPLES);
      const encoder = new AudioEncoder({
        output: (chunk) => {
          const packet = new Uint8Array(chunk.byteLength);
          chunk.copyTo(packet);
          packedSamples += PACKET_SAMPLES;
          while (blocks.length > 1 && blocks[0]!.end < packedSamples) blocks.shift();
          events.packet(packet, blocks[0]!.arrival);
        },
        error: () => interrupt(interruption.encoder),
      });
      cleanup.push(() => encoder.state !== "closed" && encoder.close());
      encoder.configure(config);

      const encode = (samples: Float32Array<ArrayBuffer>) => {
        if (encoder.state !== "configured") return;
        const data = new AudioData({
          format: "f32-planar",
          sampleRate: RECORDED_SAMPLE_RATE,
          numberOfChannels: 1,
          numberOfFrames: samples.length,
          timestamp: (encodedSamples / RECORDED_SAMPLE_RATE) * 1_000_000,
          data: samples,
        });
        encodedSamples += samples.length;
        blocks.push({ end: encodedSamples, arrival: heardAt });
        encoder.encode(data);
        data.close();
      };
      const hear = (samples: Float32Array) => {
        heardAt = performance.now();
        if (paused) return;
        events.delivered?.(samples);
        firstSound.resolve();
        for (let read = 0; read < samples.length;) {
          const part = samples.subarray(read, read + LEVEL_SAMPLES - collected);
          block.set(part, collected);
          collected += part.length;
          read += part.length;
          if (collected < LEVEL_SAMPLES) continue;
          collected = 0;
          encode(block);
          events.level(loudness(block));
        }
      };

      const source = context.createMediaStreamSource(stream);
      const processor = new AudioWorkletNode(context, "cake-dictation-pcm");
      const silent = context.createGain();
      silent.gain.value = 0;
      const drained = new Set<() => void>();
      processor.port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data instanceof Float32Array) hear(data);
        else if (data === "flushed") for (const resolve of drained) resolve();
      };
      /** Everything that the microphone heard until now has reached `hear`. */
      const drain = () =>
        new Promise<void>((resolve) => {
          drained.add(resolve);
          // A context that iOS interrupted may never answer.
          setTimeout(resolve, 500);
          processor.port.postMessage("flush");
        });
      const deliver = async () => {
        if (collected) encode(block.slice(0, collected));
        collected = 0;
        if (encoder.state === "configured")
          await within(ENCODER_FLUSH_MS, encoder.flush()).catch(() => undefined);
      };

      const stop = () =>
        (stopping ??= (async () => {
          track.stop();
          source.disconnect();
          await drain();
          processor.port.onmessage = null;
          await deliver();
          release();
        })());
      const pause = async () => {
        track.enabled = false;
        await drain();
        if (stopping || paused) return;
        paused = true;
        await deliver();
      };
      const resume = () => {
        if (stopping) return;
        // What follows is a recording of its own, so it starts on a whole packet.
        if (encoder.state === "configured") encoder.configure(config);
        blocks.splice(0);
        packedSamples = encodedSamples;
        heardAt = performance.now();
        paused = false;
        track.enabled = true;
        if (track.muted) waitForSound();
      };
      const interrupt = (message: string) => {
        if (stopping) return;
        void stop().then(() => {
          if (!signal.aborted) events.interrupted(message);
        });
      };

      let muted: ReturnType<typeof setTimeout> | undefined;
      const waitForSound = () => {
        clearTimeout(muted);
        // A call that ends before the user wants to be heard again has taken nothing from them.
        muted = setTimeout(() => !paused && interrupt(interruption.muted), MUTED_MS);
      };
      const listeners = new AbortController();
      const listen = { signal: listeners.signal };
      track.addEventListener("ended", () => interrupt(interruption.ended), listen);
      track.addEventListener("mute", waitForSound, listen);
      track.addEventListener("unmute", () => clearTimeout(muted), listen);
      // Timers sleep with a locked phone, so this also notices the gap right after waking up.
      const watch = setInterval(() => {
        if (!paused && performance.now() - heardAt > SILENT_MICROPHONE_MS)
          interrupt(interruption.silent);
      }, 500);
      signal.addEventListener("abort", () => void stop(), listen);
      cleanup.push(
        () => listeners.abort(),
        () => clearTimeout(muted),
        () => clearInterval(watch),
        keepScreenOn(),
      );

      source.connect(processor).connect(silent).connect(context.destination);
      // Sound proves more than this answer, which iOS can leave out.
      await within(AUDIO_STEP_MS, Promise.race([context.resume(), firstSound.promise]));
      signal.throwIfAborted();
      heardAt = performance.now();
      return { stop, pause, resume };
    } catch (error) {
      release();
      if (signal.aborted) throw signal.reason;
      throw error instanceof DOMException || !(error instanceof Error)
        ? new Error(startProblem(error), { cause: error })
        : error;
    }
  },
};
