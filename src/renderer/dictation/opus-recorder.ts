import {
  RECORDED_BITS_PER_SECOND,
  RECORDED_PACKET_MS,
  RECORDED_SAMPLE_RATE,
} from "../../contracts/dictation/recorded-dictation";
import workletUrl from "./pcm-worklet.js?url";

export interface OpusRecorderEvents {
  /** One compressed packet of 20 ms. */
  packet(packet: Uint8Array): void;
  /** Loudness of the last 100 ms, from 0 to 1. */
  level(level: number): void;
  /** The microphone stopped by itself. Everything it heard before has been delivered. */
  interrupted(message: string): void;
}
export interface ActiveOpusRecorder {
  /** Closes the microphone after delivering everything it heard. */
  stop(): Promise<void>;
}
export interface OpusRecorder {
  /** Why this browser cannot record. */
  problem(): string | undefined;
  /** Call it directly from a tap: iOS opens the microphone only then. */
  start(events: OpusRecorderEvents, signal: AbortSignal): Promise<ActiveOpusRecorder>;
}

const LEVEL_SAMPLES = RECORDED_SAMPLE_RATE / 10;
/** iOS mutes the microphone for a call or a locked screen. A shorter gap is not worth a stop. */
const MUTED_MS = 1_000;
const SILENT_MICROPHONE_MS = 3_000;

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
    return "Cake has no access to the microphone. Tap the microphone again and allow it, or allow it for this site in your browser's settings.";
  if (name === "NotFoundError") return "No microphone was found.";
  return "The microphone didn't start. A call or another app may be using it.";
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
      return "Browsers share the microphone only over HTTPS. Open Cake at its HTTPS address to dictate.";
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
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      const track = stream.getAudioTracks()[0]!;
      cleanup.push(() => track.stop());
      signal.throwIfAborted();
      if (!(await AudioEncoder.isConfigSupported(config)).supported) throw new Error(unsupported);
      const context = new AudioContext({ sampleRate: RECORDED_SAMPLE_RATE });
      cleanup.push(() => void context.close());
      await context.audioWorklet.addModule(workletUrl);

      let stopping: Promise<void> | undefined;
      let encodedSamples = 0;
      let collected = 0;
      let heardAt = performance.now();
      const block = new Float32Array(LEVEL_SAMPLES);
      const encoder = new AudioEncoder({
        output: (chunk) => {
          const packet = new Uint8Array(chunk.byteLength);
          chunk.copyTo(packet);
          events.packet(packet);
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
        encoder.encode(data);
        data.close();
      };
      const hear = (samples: Float32Array) => {
        heardAt = performance.now();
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
      let drained: (() => void) | undefined;
      processor.port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data instanceof Float32Array) hear(data);
        else if (data === "flushed") drained?.();
      };

      const stop = () =>
        (stopping ??= (async () => {
          track.stop();
          source.disconnect();
          // A context that iOS interrupted may never answer.
          await new Promise<void>((resolve) => {
            drained = resolve;
            setTimeout(resolve, 500);
            processor.port.postMessage("flush");
          });
          processor.port.onmessage = null;
          if (collected) encode(block.slice(0, collected));
          if (encoder.state === "configured") await encoder.flush().catch(() => undefined);
          release();
        })());
      const interrupt = (message: string) => {
        if (stopping) return;
        void stop().then(() => {
          if (!signal.aborted) events.interrupted(message);
        });
      };

      let muted: ReturnType<typeof setTimeout> | undefined;
      const listeners = new AbortController();
      const listen = { signal: listeners.signal };
      track.addEventListener("ended", () => interrupt(interruption.ended), listen);
      track.addEventListener(
        "mute",
        () => (muted = setTimeout(() => interrupt(interruption.muted), MUTED_MS)),
        listen,
      );
      track.addEventListener("unmute", () => clearTimeout(muted), listen);
      // Timers sleep with a locked phone, so this also notices the gap right after waking up.
      const watch = setInterval(() => {
        if (performance.now() - heardAt > SILENT_MICROPHONE_MS) interrupt(interruption.silent);
      }, 500);
      signal.addEventListener("abort", () => void stop(), listen);
      cleanup.push(
        () => listeners.abort(),
        () => clearTimeout(muted),
        () => clearInterval(watch),
        keepScreenOn(),
      );

      source.connect(processor).connect(silent).connect(context.destination);
      await context.resume();
      signal.throwIfAborted();
      heardAt = performance.now();
      return { stop };
    } catch (error) {
      release();
      if (signal.aborted) throw signal.reason;
      throw error instanceof DOMException || !(error instanceof Error)
        ? new Error(startProblem(error), { cause: error })
        : error;
    }
  },
};
