import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeechPlayback } from "../../../src/renderer/speech/playback";
import type { SpeechOutputAudio } from "../../../src/contracts/speech/speech-output-data";

function audio(samples: number[]): SpeechOutputAudio {
  const bytes = new Uint8Array(samples.length * 2),
    view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return { encoding: "pcm_s16le", sampleRate: 24000, pcm: btoa(String.fromCharCode(...bytes)) };
}
function webAudio(resume?: () => Promise<void>) {
  const contexts: Context[] = [];
  class Node {
    buffer: { data: Float32Array } | undefined;
    onended: (() => void) | undefined;
    startAt = 0;
    stop = vi.fn();
    disconnect = vi.fn();
    connect = vi.fn();
    start(at: number) {
      this.startAt = at;
    }
    end() {
      this.onended?.();
    }
  }
  class Context {
    currentTime = 0;
    destination = {};
    nodes: Node[] = [];
    state: AudioContextState = "suspended";
    onstatechange: (() => void) | null = null;
    close = vi.fn(async () => {
      this.state = "closed";
    });
    suspend = vi.fn(async () => {
      this.state = "suspended";
      this.onstatechange?.();
    });
    resume = vi.fn(
      resume ??
        (async () => {
          this.state = "running";
        }),
    );
    constructor() {
      contexts.push(this);
    }
    createBuffer(_channels: number, length: number) {
      const data = new Float32Array(length);
      return { data, getChannelData: () => data };
    }
    createBufferSource() {
      const node = new Node();
      this.nodes.push(node);
      return node;
    }
  }
  vi.stubGlobal("AudioContext", Context);
  return contexts;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("streaming speech playback", () => {
  it("plays a quiet waiting cue on the same output and silences it for an answer", async () => {
    const contexts = webAudio();
    const playback = createSpeechPlayback();
    const signal = new AbortController().signal;
    await playback.start(signal);
    playback.cue!();
    const output = contexts[0]!;
    const cue = output.nodes[0]!;
    const peak = Math.max(...cue.buffer!.data);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(0.1);
    await playback.start(signal);
    expect(cue.disconnect).toHaveBeenCalledOnce();
    await playback.enqueue(audio([10]), signal);
    playback.cue!();
    expect(output.nodes).toHaveLength(2);
    expect(contexts).toHaveLength(1);
    playback.stop();
  });
  it("schedules mono signed little-endian PCM in chunk order without waiting for the whole reply", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    await playback.enqueue(audio([-32768, 0, 32767]), signal);
    await playback.enqueue(audio([100]), signal);
    expect(contexts[0]!.nodes[0]!.buffer!.data).toEqual(new Float32Array([-1, 0, 32767 / 32768]));
    expect(contexts[0]!.nodes[1]!.startAt).toBe(3 / 24000);
    playback.stop();
  });
  it("tells a late piece of sound from a device that stood still", async () => {
    vi.useFakeTimers();
    const contexts = webAudio(),
      playback = createSpeechPlayback({ leadSeconds: 0.15 }),
      signal = new AbortController().signal,
      ended = vi.fn();
    await playback.start(signal);
    const context = contexts[0]!;
    const play = async (seconds: number, heldMs = 0) => {
      vi.advanceTimersByTime(seconds * 1000 + heldMs);
      context.currentTime += seconds;
    };
    const piece = audio(Array.from({ length: 2400 }, () => 1));
    await playback.enqueue(piece, signal, ended);
    await playback.enqueue(piece, signal, ended);
    await play(0.25);
    context.nodes[0]!.end();
    await play(0.1);
    context.nodes[1]!.end();
    // The next one comes 50 ms too late, and waits for the usual lead.
    await play(0.05);
    await playback.enqueue(piece, signal, ended);
    await play(0.25, 400);
    context.nodes[2]!.end();
    expect(ended.mock.calls.map((call) => call.map(Math.round))).toEqual([
      [100, 0, 0],
      [100, 0, 0],
      [100, 200, 400],
    ]);
    playback.stop();
  });
  it("lets one voice finish before another one with its own sample rate", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    await playback.enqueue(audio([1, 2]), signal);
    const next = playback.enqueue({ ...audio([3, 4]), sampleRate: 44_100 }, signal);
    expect(contexts).toHaveLength(1);
    contexts[0]!.nodes[0]!.end();
    await next;
    await playback.enqueue({ ...audio([5]), sampleRate: 44_100 }, signal);
    expect(contexts).toHaveLength(2);
    expect(contexts[0]!.close).toHaveBeenCalledOnce();
    expect(contexts[1]!.nodes[1]!.startAt).toBe(2 / 44_100);
    playback.stop();
  });
  it("confirms only ended buffers, measures rendered duration and audio-clock gaps, and discards late stop callbacks", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    const ended = vi.fn(),
      first = vi.fn();
    await playback.enqueue(audio(Array(240).fill(1)), signal, ended);
    playback.mark(first);
    expect(ended).not.toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
    const ctx = contexts[0]!;
    ctx.nodes[0]!.end();
    expect(ended).toHaveBeenCalledWith(10, 0, expect.any(Number));
    expect(first).toHaveBeenCalledOnce();
    ctx.currentTime = 0.03;
    await playback.enqueue(audio([1]), signal, ended);
    ctx.nodes[1]!.end();
    expect(ended.mock.calls[1]?.[1]).toBeCloseTo(20);
    await playback.enqueue(audio([2]), signal, ended);
    playback.stop();
    ctx.nodes[2]!.end();
    expect(ended).toHaveBeenCalledTimes(2);
  });
  it("backpressures enqueue to a bounded five-second scheduled-audio window", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    const chunk = audio(Array(24000).fill(0));
    for (let i = 0; i < 5; i++) await playback.enqueue(chunk, signal);
    const pending = playback.enqueue(chunk, signal);
    await Promise.resolve();
    expect(contexts[0]!.nodes).toHaveLength(5);
    contexts[0]!.currentTime = 1;
    contexts[0]!.nodes[0]!.end();
    await pending;
    expect(contexts[0]!.nodes[5]!.startAt).toBe(5);
    playback.stop();
  });
  it("stop immediately silences scheduled nodes and a fresh start cannot receive stale-generation audio", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      controller = new AbortController();
    await playback.start(controller.signal);
    const chunk = audio(Array(24000).fill(0));
    for (let i = 0; i < 5; i++) await playback.enqueue(chunk, controller.signal);
    const stale = playback.enqueue(chunk, controller.signal);
    const rejection = expect(stale).rejects.toThrow("stopped");
    playback.stop();
    expect(contexts[0]!.nodes.every((node) => node.stop.mock.calls.length === 1)).toBe(true);
    await playback.start(new AbortController().signal);
    await rejection;
    expect(contexts[1]!.nodes).toHaveLength(0);
    playback.stop();
  });
  it("drain waits for the last audible sample, and abort/disposal release pending waits and the audio context", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      controller = new AbortController();
    await playback.start(controller.signal);
    await playback.enqueue(audio([1]), controller.signal);
    let drained = false;
    const drain = playback.drain(controller.signal).then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    contexts[0]!.nodes[0]!.end();
    await drain;
    expect(drained).toBe(true);
    await playback.enqueue(audio([1]), controller.signal);
    const cancelled = playback.drain(controller.signal);
    const rejection = expect(cancelled).rejects.toThrow();
    controller.abort();
    await rejection;
    expect(contexts[0]!.close).toHaveBeenCalledOnce();
  });
  it("reuses the entry context for output and transfers cancellation to the new owner", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback();
    const entry = new AbortController(),
      output = new AbortController();
    await playback.start(entry.signal);
    await playback.start(output.signal);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.close).not.toHaveBeenCalled();
    entry.abort();
    await playback.enqueue(audio([100]), output.signal);
    output.abort();
    expect(contexts[0]!.close).toHaveBeenCalledOnce();
  });
  it("reports an audio context that stays suspended instead of scheduling inaudible output", async () => {
    const contexts = webAudio(async () => {}),
      playback = createSpeechPlayback();
    await expect(playback.start(new AbortController().signal)).rejects.toThrow(
      "Speech audio is suspended",
    );
    expect(contexts[0]!.close).toHaveBeenCalledOnce();
  });
  it("bounds a hung resume and promptly cancels it on exit", async () => {
    vi.useFakeTimers();
    const contexts = webAudio(() => new Promise(() => {})),
      playback = createSpeechPlayback();
    const stalled = playback.start(new AbortController().signal);
    const rejection = expect(stalled).rejects.toThrow("Speech audio did not start");
    await vi.advanceTimersByTimeAsync(5000);
    await rejection;
    expect(contexts[0]!.close).toHaveBeenCalledOnce();
    const controller = new AbortController();
    const cancelled = playback.start(controller.signal);
    const aborted = expect(cancelled).rejects.toThrow();
    controller.abort();
    await aborted;
    expect(contexts[1]!.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("wakes a pending drain when the output device suspends and surfaces an actionable error", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    await playback.enqueue(audio([100]), signal);
    const drained = playback.drain(signal);
    const rejection = expect(drained).rejects.toThrow("Speech audio is suspended");
    contexts[0]!.state = "suspended";
    contexts[0]!.onstatechange?.();
    await rejection;
    playback.stop();
  });
  it("rejects malformed base64, oversized or sample-misaligned PCM before playback", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    for (const pcm of ["!!==", "AA==", "A".repeat(87388), ""])
      await expect(
        playback.enqueue({ encoding: "pcm_s16le", sampleRate: 24000, pcm }, signal),
      ).rejects.toThrow("Invalid speech audio");
    expect(contexts[0]!.nodes).toHaveLength(0);
    playback.stop();
  });
  it("pause suspends the audio clock so queued audio waits instead of failing, and resume continues it", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    const chunk = audio(Array(24000).fill(0));
    for (let i = 0; i < 5; i++) await playback.enqueue(chunk, signal);
    await playback.pause();
    expect(contexts[0]!.suspend).toHaveBeenCalledOnce();
    let queued = false;
    const pending = playback.enqueue(chunk, signal).then(() => {
      queued = true;
    });
    const drain = playback.drain(signal);
    contexts[0]!.onstatechange?.();
    await Promise.resolve();
    expect(queued).toBe(false);
    await playback.resume();
    expect(contexts[0]!.state).toBe("running");
    contexts[0]!.currentTime = 1;
    contexts[0]!.nodes[0]!.end();
    await pending;
    expect(queued).toBe(true);
    for (const node of contexts[0]!.nodes.slice(1)) node.end();
    await drain;
    playback.stop();
  });
  it("starts paused when paused before the audio context resumed", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.pause();
    await playback.start(signal);
    expect(contexts[0]!.state).toBe("suspended");
    await playback.enqueue(audio([1]), signal);
    expect(contexts[0]!.nodes).toHaveLength(1);
    playback.stop();
  });
  it("marks fire when audio scheduled before them has played, and stop discards them", async () => {
    const contexts = webAudio(),
      playback = createSpeechPlayback(),
      signal = new AbortController().signal;
    await playback.start(signal);
    const now = vi.fn();
    playback.mark(now);
    expect(now).toHaveBeenCalledOnce();
    await playback.enqueue(audio([1]), signal);
    await playback.enqueue(audio([2]), signal);
    const later = vi.fn();
    playback.mark(later);
    contexts[0]!.nodes[0]!.end();
    expect(later).not.toHaveBeenCalled();
    contexts[0]!.nodes[1]!.end();
    expect(later).toHaveBeenCalledOnce();
    await playback.enqueue(audio([3]), signal);
    const discarded = vi.fn();
    playback.mark(discarded);
    playback.stop();
    contexts[0]!.nodes[2]!.end();
    expect(discarded).not.toHaveBeenCalled();
  });
});

describe("the voice in the browser app", () => {
  const remote = () => createSpeechPlayback({ leadSeconds: 0.15, keepsSpeaker: true });

  it("starts each answer a little late, and keeps the speaker between answers", async () => {
    const contexts = webAudio();
    const playback = remote();
    const first = new AbortController();
    await playback.start(first.signal);
    await playback.enqueue(audio(Array(2_400).fill(1)), first.signal);
    await playback.enqueue(audio([1]), first.signal);
    expect(contexts[0]!.nodes.map(({ startAt }) => startAt)).toEqual([0.15, 0.25]);
    // An interruption silences what is scheduled.
    playback.stop();
    expect(contexts[0]!.nodes.every((node) => node.stop.mock.calls.length === 1)).toBe(true);
    expect(contexts[0]!.close).not.toHaveBeenCalled();
    contexts[0]!.currentTime = 2;
    const second = new AbortController().signal;
    await playback.start(second);
    await playback.enqueue(audio([1]), second);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.nodes[2]!.startAt).toBeCloseTo(2.15);
    playback.close!();
    expect(contexts[0]!.close).toHaveBeenCalledOnce();
  });

  it("waits through a call instead of ending the voice, and asks for the sound back", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { visibilityState: "visible" });
    const contexts = webAudio();
    const playback = remote();
    const { signal } = new AbortController();
    await playback.start(signal);
    const context = contexts[0]!;
    context.state = "running";
    await playback.enqueue(audio([1]), signal);
    context.resume.mockImplementation(async () => {});
    await context.suspend();
    expect(playback.interrupted).toBe(true);
    await playback.enqueue(audio([2]), signal);
    let drained = false;
    void playback.drain(signal).then(() => (drained = true));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(context.resume.mock.calls.length).toBeGreaterThan(2);
    expect(drained).toBe(false);
    context.state = "running";
    context.onstatechange?.();
    expect(playback.interrupted).toBe(false);
    for (const node of context.nodes) node.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(true);
    // Nothing goes on asking after voice mode is over.
    playback.close!();
    const asked = context.resume.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(context.resume.mock.calls.length).toBe(asked);
  });
});
