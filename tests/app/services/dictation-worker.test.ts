import type { EventEmitter } from "node:events";
import type { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS } from "../../../src/contracts/dictation/dictation-data";
import { ParakeetWorker } from "../../../src/services/dictation/local-parakeet";

interface FakeProcess extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
  requests: unknown[];
}
const native = vi.hoisted(() => ({ processes: [] as FakeProcess[] }));
vi.mock("node:child_process", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  return {
    spawn: () => {
      const process = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(),
        requests: [] as unknown[],
      });
      process.stdin.on("data", (buffer: Buffer) =>
        process.requests.push(JSON.parse(buffer.toString())),
      );
      native.processes.push(process);
      return process;
    },
  };
});
beforeEach(() => {
  vi.useFakeTimers();
  native.processes.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});
const worker = (trial?: string) => new ParakeetWorker("/helper", "/model", "/vocabulary", trial);
const readyWorker = async (trial?: string) => {
  const active = worker(trial);
  native.processes[0]!.stdout.write('{"ready":true}\n');
  await active.ready;
  return active;
};

it("classifies unexpected connection loss during both startup and warm inference as recoverable", async () => {
  const active = await readyWorker();
  const result = active.transcribe({ utteranceId: "field", pcm: "", final: false });
  native.processes[0]!.emit("exit", 1, null);
  await expect(result).rejects.toMatchObject({ code: "engine-exit" });
  const startup = worker();
  native.processes[1]!.stderr.write("Model configuration invalid");
  native.processes[1]!.emit("exit", 1, null);
  await expect(startup.ready).rejects.toMatchObject({ code: "engine-exit" });
});

it("does not mistake a resolved startup promise for a healthy retained worker after idle disconnect", async () => {
  const active = await readyWorker();
  await active.prepare();
  native.processes[0]!.emit("exit", 1, null);
  await expect(active.prepare()).rejects.toMatchObject({ code: "engine-exit" });
});

it("enforces the existing 30-second inference deadline with a typed timeout and kills the worker", async () => {
  const active = await readyWorker();
  const result = expect(
    active.detectSpeech({ captureId: "capture", pcm: "" }),
  ).rejects.toMatchObject({ code: "engine-timeout" });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(native.processes[0]!.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(native.processes[0]!.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

it("bounds real speaker preparation as a separate helper command", async () => {
  const active = await readyWorker();
  const process = native.processes[0]!;
  const request = vi.fn();
  process.stdin.on("data", request);
  const result = expect(active.prepareSpeaker()).rejects.toMatchObject({ code: "engine-timeout" });
  expect(request.mock.calls[0]?.[0].toString()).toBe('{"operation":"prepareSpeaker"}\n');
  await vi.advanceTimersByTimeAsync(DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS - 1);
  expect(process.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(process.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

const filteredAudio = {
  utteranceId: "field",
  speakerRoundId: "round",
  pcm: "AAAAPw==", // one float32 sample, 0.5
  final: false,
};

it("does not start the configured trial or change recognition requests when filtering is off", async () => {
  const active = await readyWorker("/trial");
  const requests = vi.fn();
  native.processes[0]!.stdin.on("data", requests);
  const audio = { utteranceId: "field", pcm: filteredAudio.pcm, final: false };
  const result = active.transcribe(audio);
  native.processes[0]!.stdout.write('{"text":"Unfiltered."}\n');
  await expect(result).resolves.toEqual({ text: "Unfiltered." });
  expect(native.processes).toHaveLength(1);
  expect(JSON.parse(requests.mock.calls[0]?.[0].toString())).toEqual({
    operation: "transcribe",
    ...audio,
    vocabulary: [],
  });
});

it("falls back to the stock speaker filter when calibration models hang during startup", async () => {
  const active = await readyWorker("/trial");
  const helper = native.processes[0]!;
  const preparing = active.prepareSpeaker();
  helper.stdout.write('{"speakerPrepared":true,"reused":false}\n');
  await vi.advanceTimersByTimeAsync(27_000);
  await expect(preparing).resolves.toEqual({ reused: false, separator: "fallback" });
  expect(native.processes[1]!.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  expect(helper.kill).not.toHaveBeenCalled();
  const recognized = active.transcribe(filteredAudio);
  helper.stdout.write('{"text":"Stock.","speakerPassedSpeech":true}\n');
  await expect(recognized).resolves.toMatchObject({ text: "Stock." });
  expect(helper.requests.at(-1)).toEqual({
    operation: "transcribe",
    ...filteredAudio,
    vocabulary: [],
  });
});

async function readyTrial() {
  const active = await readyWorker("/trial");
  const helper = native.processes[0]!;
  const preparing = active.prepareSpeaker();
  const trial = native.processes[1]!;
  helper.stdout.write('{"speakerPrepared":true,"reused":false}\n');
  trial.stdout.write('{"ready":true}\n');
  await expect(preparing).resolves.toMatchObject({ separator: "ready", separationTrial: true });
  return { active, helper, trial };
}

it("keeps native round ownership and resets buffered sidecar audio only for that round", async () => {
  const { active, helper, trial } = await readyTrial();
  helper.stdin.once("data", () => helper.stdout.write('{"text":"","speakerPassedSpeech":false}\n'));
  const trialRequest = vi.fn();
  trial.stdin.on("data", trialRequest);
  const recognized = active.transcribe(filteredAudio);
  trial.stdout.write('{"pcm":"AAAAAA==","enrolled":true}\n');
  await expect(recognized).resolves.toMatchObject({ separator: "enrolled" });
  expect(helper.requests.at(-1)).toMatchObject({
    speakerRoundId: "round",
    speakerPreprocessed: true,
    pcm: "AAAAAA==",
  });
  expect(JSON.parse(trialRequest.mock.calls[0]?.[0].toString())).toMatchObject({
    fresh: true,
    pcm: filteredAudio.pcm,
  });
  const unrelated = active.endRound("old-round");
  helper.stdout.write('{"roundEnded":true}\n');
  await unrelated;
  expect(trialRequest).toHaveBeenCalledTimes(1);
  const ended = active.endRound("round");
  expect(trialRequest.mock.calls[1]?.[0].toString()).toBe('{"operation":"reset"}\n');
  helper.stdout.write('{"roundEnded":true}\n');
  trial.stdout.write('{"reset":true}\n');
  await ended;
  active.close();
  expect(trial.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

it("recovers the current batch with the stock filter when a running separator fails", async () => {
  const { active, helper, trial } = await readyTrial();
  const request = vi.fn();
  helper.stdin.on("data", (buffer: Buffer) => {
    request(JSON.parse(buffer.toString()));
    helper.stdout.write('{"text":"Still working."}\n');
  });
  const recognized = active.transcribe(filteredAudio);
  // Valid JSON with unusable PCM must not reach and kill the native helper.
  trial.stdout.write('{"pcm":"AQ==","enrolled":false}\n');
  await expect(recognized).resolves.toEqual({ text: "Still working.", separator: "fallback" });
  expect(request).toHaveBeenLastCalledWith({
    operation: "transcribe",
    ...filteredAudio,
    vocabulary: [],
  });
  expect(trial.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  expect(helper.kill).not.toHaveBeenCalled();
  await expect(active.transcribe({ ...filteredAudio, final: true })).resolves.toEqual({
    text: "Still working.",
  });
  expect(native.processes).toHaveLength(2);
});

it("abandons a hung trial inference before capture can build an eight-second backlog", async () => {
  const { active, helper, trial } = await readyTrial();
  helper.stdin.on("data", () => helper.stdout.write('{"text":"Recovered."}\n'));
  const recognized = active.transcribe({
    ...filteredAudio,
    pcm: Buffer.alloc(12_800 * 4).toString("base64"),
  });
  await vi.advanceTimersByTimeAsync(4_100);
  await expect(recognized).resolves.toMatchObject({ text: "Recovered.", separator: "fallback" });
  expect(trial.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

it("keeps startup's 180-second deadline and explicit close distinct from transient failures", async () => {
  const startup = worker();
  const result = expect(startup.ready).rejects.toMatchObject({ code: "engine-timeout" });
  await vi.advanceTimersByTimeAsync(180_000);
  await result;
  const active = worker();
  const stopped = expect(active.ready).rejects.toMatchObject({ code: "stopped" });
  active.close();
  await stopped;
});

it("keeps explicit native startup/configuration errors manual rather than restarting repeatedly", async () => {
  const active = worker();
  const result = expect(active.prepare()).rejects.not.toHaveProperty("code");
  native.processes[0]!.stdout.write('{"error":"Model configuration invalid"}\n');
  native.processes[0]!.emit("exit", 1, null);
  await result;
});

it("does not classify arbitrary native/provider error strings as retryable", async () => {
  const active = await readyWorker();
  const result = active.transcribe({ utteranceId: "field", pcm: "", final: false });
  native.processes[0]!.stdout.write(
    '{"error":"CoreML configuration or unknown provider failure"}\n',
  );
  await expect(result).rejects.not.toHaveProperty("code");
  active.close();
});
