import { describe, expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import type { Microphone } from "../../../src/renderer/dictation/microphone";
import {
  openSpeechCapture,
  speechDetector,
  type SpeechCaptureEvents,
} from "../../../src/renderer/dictation/speech-capture";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function microphone() {
  let callback: (samples: Float32Array) => void = () => {};
  const stop = vi.fn();
  const finish = vi.fn(async () => {});
  const device: Microphone = {
    open: async (onAudio) => {
      callback = onAudio;
      return { stop, finish, discardPending: async () => {} };
    },
    devices: async () => [],
  };
  return { device, stop, finish, push: (samples: Float32Array) => callback(samples) };
}

const thresholds = { start: 0.6, continuation: 0.4 };
const everyone: Client["dictation"]["detectVoices"] = async () => {
  throw new Error("Nobody asked for voices");
};
const listener = (detectSpeech: Client["dictation"]["detectSpeech"]) =>
  speechDetector({ detectSpeech, detectVoices: everyone }, thresholds, null);
const events = (
  audio: SpeechCaptureEvents["audio"],
  failed: (error: unknown) => void,
): SpeechCaptureEvents => ({ audio, failed, others: () => {}, ended: () => {} });

describe("native speech capture adapter", () => {
  it("serializes detector calls, preserves audio order and flushes a final partial frame", async () => {
    const mic = microphone();
    const first = deferred<boolean>();
    const detect = vi
      .fn<Client["dictation"]["detectSpeech"]>()
      .mockImplementationOnce(async () => first.promise)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const audio = vi.fn();
    const error = vi.fn();
    const capture = await openSpeechCapture(
      mic.device,
      listener(detect),
      events(audio, error),
      new AbortController().signal,
      "usb",
    );
    mic.push(new Float32Array(4096).fill(0.1));
    mic.push(new Float32Array(4096).fill(0.2));
    mic.push(new Float32Array(37).fill(0.3));
    expect(detect).toHaveBeenCalledTimes(1);
    const finish = capture.finish();
    first.resolve(true);
    await finish;
    expect(detect).toHaveBeenCalledTimes(3);
    expect(new Set(detect.mock.calls.map(([request]) => request.captureId)).size).toBe(1);
    expect(
      audio.mock.calls.map(([samples, speech]) => [samples.length, samples[0], speech]),
    ).toEqual([
      [4096, Math.fround(0.1), true],
      [4096, Math.fround(0.2), false],
      [37, Math.fround(0.3), true],
    ]);
    expect(error).not.toHaveBeenCalled();
    expect(mic.finish).toHaveBeenCalledTimes(1);
    expect(mic.stop).toHaveBeenCalledTimes(1);
  });
  it("holds later audio behind an awaited utterance-boundary consumer, including finish", async () => {
    const mic = microphone();
    const boundary = deferred<void>();
    const started = deferred<void>();
    const detect = vi.fn<Client["dictation"]["detectSpeech"]>(async () => true);
    const audio = vi.fn(async () => {
      if (audio.mock.calls.length === 1) {
        started.resolve();
        await boundary.promise;
      }
    });
    const error = vi.fn();
    const capture = await openSpeechCapture(
      mic.device,
      listener(detect),
      events(audio, error),
      new AbortController().signal,
      "",
    );
    mic.push(new Float32Array(8192));
    await started.promise;
    const finished = capture.finish();
    expect(detect).toHaveBeenCalledOnce();
    expect(audio).toHaveBeenCalledOnce();
    expect(mic.stop).not.toHaveBeenCalled();
    boundary.resolve();
    await finished;
    expect(detect).toHaveBeenCalledTimes(2);
    expect(audio).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
    expect(mic.stop).toHaveBeenCalledOnce();
  });
  it("drops late detection and buffered frames on capture cancellation", async () => {
    const mic = microphone();
    const result = deferred<boolean>();
    const detect = vi.fn<Client["dictation"]["detectSpeech"]>(async () => result.promise);
    const audio = vi.fn(),
      error = vi.fn();
    const controller = new AbortController();
    const capture = await openSpeechCapture(
      mic.device,
      listener(detect),
      events(audio, error),
      controller.signal,
      "",
    );
    mic.push(new Float32Array(8192));
    controller.abort();
    result.resolve(true);
    await capture.finish();
    capture.stop();
    expect(audio).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(detect).toHaveBeenCalledTimes(1);
    expect(mic.stop).toHaveBeenCalledTimes(1);
  });
  it("fails visibly instead of accumulating an unbounded detection backlog", async () => {
    const mic = microphone();
    const result = deferred<boolean>();
    const detect = vi.fn<Client["dictation"]["detectSpeech"]>(async () => result.promise);
    const audio = vi.fn(),
      error = vi.fn();
    const capture = await openSpeechCapture(
      mic.device,
      listener(detect),
      events(audio, error),
      new AbortController().signal,
      "",
    );
    mic.push(new Float32Array(33 * 4096));
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining("cannot keep up"),
        queuedSeconds: (32 * 4096) / 16_000,
      }),
    );
    expect(mic.stop).toHaveBeenCalledTimes(1);
    result.resolve(true);
    await capture.finish();
    expect(audio).not.toHaveBeenCalled();
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it("gives frames in order once their voice is known, and the open ones when it finishes", async () => {
    const mic = microphone();
    const detectVoices = vi
      .fn<Client["dictation"]["detectVoices"]>()
      .mockResolvedValueOnce({ verdicts: [], others: 0, undecided: true })
      .mockResolvedValueOnce({ verdicts: [true, false], others: 1, undecided: false })
      .mockResolvedValueOnce({ verdicts: [], others: 0, undecided: true });
    const detectSpeech = vi.fn<Client["dictation"]["detectSpeech"]>();
    const heard: [number, boolean][] = [];
    const others = vi.fn();
    const capture = await openSpeechCapture(
      mic.device,
      speechDetector({ detectSpeech, detectVoices }, thresholds, ["me"]),
      {
        ...events((samples, speech) => void heard.push([samples[0]!, speech]), vi.fn()),
        others,
      },
      new AbortController().signal,
      "",
    );
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    mic.push(new Float32Array(4096).fill(0.25));
    await settle();
    expect(heard).toEqual([]);
    expect(capture).toMatchObject({ undecided: true, unheard: 4096 });
    mic.push(new Float32Array(4096).fill(0.5));
    await settle();
    expect(heard).toEqual([
      [0.25, true],
      [0.5, false],
    ]);
    expect(others).toHaveBeenCalledExactlyOnceWith(4096);
    expect(capture).toMatchObject({ undecided: false, unheard: 0 });
    // Nothing comes any more that could tell whose voice it was. Recognition checks it again.
    mic.push(new Float32Array(4096).fill(0.75));
    await capture.finish();
    expect(heard.at(-1)).toEqual([0.75, true]);
    expect(detectSpeech).not.toHaveBeenCalled();
    expect(detectVoices.mock.calls[0]![0]).toMatchObject({ thresholds, voiceIds: ["me"] });
  });
});
