import type { SpeechOutputAudio } from "../../contracts/speech/speech-output-data";
import { recordVoiceDiagnostic } from "./diagnostics";
import { waitingSound } from "./waiting-sound";

const RESUME_TIMEOUT_MS = 5000;

export interface SpeechPlayback {
  start(signal: AbortSignal): Promise<void>;
  enqueue(
    audio: SpeechOutputAudio,
    signal: AbortSignal,
    /** `gapMs`: nothing was left to play before this. `heldMs`: the device stood still with sound in
     * it, as its clock shows. Cake itself never holds the voice back for a possible interruption. */
    ended?: (durationMs: number, gapMs: number, heldMs?: number) => void,
  ): Promise<void>;
  /** A rendered-buffer boundary, not a synthesis or scheduling receipt. */
  mark?(callback: () => void): void;
  /** Plays the soft sound with which Cake starts to wait for the rest of a sentence. */
  cue?(): void;
  drain(signal: AbortSignal): Promise<void>;
  stop(): void;
  /** The device took the sound away for a while, for example for a call. It goes on after that. */
  readonly interrupted?: boolean;
  /** Voice mode is over, so the speaker is free. Without this, `stop` frees it. */
  close?(): void;
}

/** Reader controls used by widget speech; voice mode needs only the streaming base. */
export interface PausableSpeechPlayback extends SpeechPlayback {
  /** Calls back once every sample scheduled so far has played; stop discards pending marks. */
  mark(callback: () => void): void;
  /** Suspends the audio clock; scheduled and queued audio wait instead of failing. */
  pause(): Promise<void>;
  resume(): Promise<void>;
}

/** How often a page asks for its sound back after a call or another app. */
const REGAIN_MS = 1_000;

/**
 * PCM is scheduled as it arrives. Node completion supplies demand, not a polling/retry loop.
 *
 * In the browser app the sound comes over the network, so each answer starts `leadSeconds` late to
 * bridge a hiccup. With `keepsSpeaker` an interruption by the device pauses the voice instead of
 * ending it, and the speaker stays open between answers: iOS lets a page open one only in a tap or
 * while the microphone is on.
 */
export function createSpeechPlayback({
  leadSeconds = 0,
  keepsSpeaker = false,
} = {}): PausableSpeechPlayback {
  let context: AudioContext | undefined;
  /** The voice's own rate, so that nothing resamples each chunk separately. */
  let rate = 24000;
  let generation = 0;
  let tail = 0;
  let loggedChunk = false;
  let paused = false;
  let last: AudioBufferSourceNode | undefined;
  const nodes = new Set<AudioBufferSourceNode>();
  /** Both clocks at the last time when sound was known to play. */
  let played = { wall: 0, audio: 0 };
  const now = (audio: AudioContext) => ({
    wall: performance.now(),
    audio: audio.currentTime * 1000,
  });
  const marks = new Map<AudioBufferSourceNode, Array<() => void>>();
  const waiters = new Set<() => void>();
  let detach: (() => void) | undefined;
  const wake = () => {
    for (const resolve of waiters) resolve();
  };
  let cue: AudioBufferSourceNode | undefined;
  const stopCue = () => {
    cue?.disconnect();
    cue = undefined;
  };
  let regaining: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    halt();
    if (!keepsSpeaker) close();
    else tail = 0;
  };
  const halt = () => {
    stopCue();
    generation++;
    detach?.();
    detach = undefined;
    for (const node of nodes) {
      node.disconnect();
      node.stop();
    }
    nodes.clear();
    marks.clear();
    last = undefined;
    paused = false;
    wake();
  };
  const close = () => {
    clearInterval(regaining);
    regaining = undefined;
    const old = context;
    context = undefined;
    tail = 0;
    if (old) {
      old.onstatechange = null;
      recordVoiceDiagnostic("playback-stop", { state: old.state });
      void old.close().catch(() => {});
    }
  };
  const open = () => {
    const audio = new AudioContext({ sampleRate: rate });
    audio.onstatechange = () => {
      recordVoiceDiagnostic("playback-state", { state: audio.state });
      if (keepsSpeaker) regain();
      wake();
    };
    return audio;
  };
  const interrupted = () =>
    keepsSpeaker && !paused && context !== undefined && context.state !== "running";
  /** iOS does not always give the sound back by itself, and says nothing when it refuses. */
  const regain = () => {
    clearInterval(regaining);
    regaining = undefined;
    if (!interrupted()) return;
    regaining = setInterval(() => {
      if (document.visibilityState === "visible") void context?.resume().catch(() => {});
    }, REGAIN_MS);
  };
  const wait = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = () => {
        waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
      if (signal.aborted) done();
    });
  const current = (revision: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (revision !== generation || !context) throw new Error("Speech playback stopped");
    if (context.state !== "running" && !keepsSpeaker && !(paused && context.state === "suspended"))
      throw new Error(
        `Speech audio is ${context.state}. Check your audio output device and re-enter voice mode.`,
      );
    return context;
  };
  return {
    stop,
    cue() {
      if (nodes.size || paused) return;
      try {
        // An interruption can have closed the voice output. Don't wait for it or count this as speech.
        const audio = (context ??= open());
        if (audio.state !== "running") return;
        const samples = waitingSound(rate);
        const buffer = audio.createBuffer(1, samples.length, rate);
        buffer.getChannelData(0).set(samples);
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(audio.destination);
        cue = source;
        source.onended = () => {
          if (cue === source) stopCue();
        };
        source.start(audio.currentTime);
      } catch {
        // A missing cue must never end the conversation or lose the waiting draft.
        stopCue();
      }
    },
    get interrupted() {
      return interrupted();
    },
    close() {
      halt();
      close();
    },
    async start(signal) {
      signal.throwIfAborted();
      stopCue();
      // Keep the context opened on entry instead of closing/recreating it for
      // every output batch. Rebind cancellation to the current output owner.
      detach?.();
      const revision = generation;
      const kept = keepsSpeaker && context !== undefined;
      const audio = context ?? open();
      context = audio;
      signal.addEventListener("abort", stop, { once: true });
      detach = () => signal.removeEventListener("abort", stop);
      loggedChunk = false;
      recordVoiceDiagnostic("playback-start", { state: audio.state });
      // During a call it would not start. The voice waits, as it does in the middle of a sentence.
      if (kept) {
        void audio.resume().catch(() => {});
        return;
      }
      /** iOS can leave the answer to `resume` out although the sound has started. */
      const running = async () => {
        while (audio.state !== "running" && revision === generation) await wait(signal);
      };
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let cancelled: (() => void) | undefined;
      try {
        await Promise.race([
          audio.resume(),
          ...(keepsSpeaker ? [running()] : []),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () =>
                reject(
                  new Error(
                    "Speech audio did not start. Check your audio output device and re-enter voice mode.",
                  ),
                ),
              RESUME_TIMEOUT_MS,
            );
            cancelled = () => reject(signal.reason);
            signal.addEventListener("abort", cancelled, { once: true });
            if (signal.aborted) cancelled();
          }),
        ]);
        if (paused) await audio.suspend();
        current(revision, signal);
        recordVoiceDiagnostic("playback-ready", { state: audio.state });
      } catch (error) {
        if (revision === generation) stop();
        throw error;
      } finally {
        clearTimeout(timeout);
        if (cancelled) signal.removeEventListener("abort", cancelled);
      }
    },
    async enqueue(audio, signal, ended) {
      const revision = generation;
      current(revision, signal);
      if (
        audio.encoding !== "pcm_s16le" ||
        !(audio.sampleRate >= 8000 && audio.sampleRate <= 96000) ||
        audio.pcm.length > 87384 ||
        audio.pcm.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(audio.pcm)
      )
        throw new Error("Invalid speech audio");
      const binary = atob(audio.pcm);
      if (!binary.length || binary.length > 65536 || binary.length % 2 !== 0)
        throw new Error("Invalid speech audio");
      const duration = binary.length / 2 / audio.sampleRate;
      let ctx = current(revision, signal);
      if (audio.sampleRate !== rate) {
        // Another voice. Let the previous one finish, then reopen the output at the new rate.
        while (nodes.size) {
          await wait(signal);
          current(revision, signal);
        }
        rate = audio.sampleRate;
        ctx.onstatechange = null;
        void ctx.close().catch(() => {});
        context = open();
        tail = 0;
        await (paused ? context.suspend() : context.resume());
        ctx = current(revision, signal);
      }
      while (Math.max(tail, ctx.currentTime) + duration - ctx.currentTime > 5) {
        await wait(signal);
        ctx = current(revision, signal);
      }
      const buffer = ctx.createBuffer(1, binary.length / 2, audio.sampleRate);
      const data = buffer.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        const value = binary.charCodeAt(i * 2) | (binary.charCodeAt(i * 2 + 1) << 8);
        data[i] = (value >= 32768 ? value - 65536 : value) / 32768;
        peak = Math.max(peak, Math.abs(data[i]!));
      }
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      if (!nodes.size) played = now(ctx);
      nodes.add(node);
      // After a pause, sound that is still on its way must not leave a gap in the first words.
      const start = tail > ctx.currentTime ? tail : ctx.currentTime + leadSeconds;
      const gap = tail ? start - tail : 0;
      node.onended = () => {
        if (revision !== generation || signal.aborted || !nodes.delete(node)) return;
        const at = now(ctx);
        const held = Math.max(0, at.wall - played.wall - (at.audio - played.audio));
        played = at;
        ended?.(duration * 1000, gap * 1000, held);
        node.disconnect();
        const callbacks = marks.get(node);
        marks.delete(node);
        for (const callback of callbacks ?? []) callback();
        wake();
      };
      last = node;
      tail = start + duration;
      node.start(start);
      // First chunk of a batch is enough to establish amplitude/device state;
      // avoid filling the console/report with every 80 ms native frame.
      if (!loggedChunk) {
        loggedChunk = true;
        recordVoiceDiagnostic("playback-chunk", {
          state: ctx.state,
          samples: data.length,
          peak,
          queuedSeconds: tail - ctx.currentTime,
        });
      }
    },
    mark(callback) {
      if (!last || !nodes.has(last)) callback();
      else marks.set(last, [...(marks.get(last) ?? []), callback]);
    },
    async pause() {
      paused = true;
      if (context?.state === "running") await context.suspend();
    },
    async resume() {
      paused = false;
      if (context?.state === "suspended") await context.resume();
      wake();
    },
    async drain(signal) {
      const revision = generation;
      current(revision, signal);
      while (nodes.size) {
        await wait(signal);
        current(revision, signal);
      }
    },
  };
}
