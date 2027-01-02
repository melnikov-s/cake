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
const worker = () => new ParakeetWorker("/helper", "/model", "/vocabulary");
const readyWorker = async () => {
  const active = worker();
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

it("drops a finished utterance that a discard filter names, for everyone who listens", async () => {
  const active = await readyWorker();
  const { stdout, requests } = native.processes[0]!;
  const say = async (text: string, final: boolean) => {
    const heard = active.transcribe(
      {
        utteranceId: "said",
        pcm: "",
        final,
        discardFilters: [{ text: "Thank you.", matchCase: false }],
      },
      [],
      true,
    );
    stdout.write(`${JSON.stringify({ text, words: [{ text, startMs: 0, endMs: 300 }] })}\n`);
    return heard;
  };
  expect(await say("Thank you", false)).toMatchObject({ text: "Thank you" });
  expect(await say("thank you!", true)).toEqual({ text: "", words: [], discarded: true });
  expect(await say("Thank you, that works.", true)).toMatchObject({
    text: "Thank you, that works.",
  });
  // The helper doesn't know these words.
  expect(JSON.stringify(requests)).not.toContain("Thank");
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

it.each([undefined, 5])(
  "rejects first-speaker helpers with protocol %s",
  async (protocolVersion) => {
    const active = await readyWorker();
    const helper = native.processes[0]!;
    const preparing = active.prepareSpeaker([Array(256).fill(0.0625)]);
    helper.stdout.write(
      `${JSON.stringify({ speakerPrepared: true, reused: true, protocolVersion })}\n`,
    );
    await expect(preparing).rejects.toThrow("Invalid response");
    expect(helper.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    await expect(active.prepare()).rejects.toThrow("Invalid response");
  },
);

it("bounds real speaker preparation as a separate helper command", async () => {
  const active = await readyWorker();
  const process = native.processes[0]!;
  const request = vi.fn();
  process.stdin.on("data", request);
  const result = expect(active.prepareSpeaker([[1]])).rejects.toMatchObject({
    code: "engine-timeout",
  });
  expect(request.mock.calls[0]?.[0].toString()).toBe(
    '{"operation":"prepareSpeaker","embeddings":[[1]]}\n',
  );
  await vi.advanceTimersByTimeAsync(DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS - 1);
  expect(process.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(process.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
});

it("sends enrollment and preparation to the native engine and omits IDs from audio", async () => {
  const active = await readyWorker();
  const helper = native.processes[0]!;
  const embedding = Array(256).fill(0.5);
  const samples = ["one"];
  const enrolling = active.enroll(samples);
  helper.stdout.write(JSON.stringify({ embedding }) + "\n");
  await expect(enrolling).resolves.toEqual(embedding);
  const preparing = active.prepareSpeaker([embedding]);
  helper.stdout.write('{"speakerPrepared":true,"reused":true,"protocolVersion":6}\n');
  await expect(preparing).resolves.toEqual({ reused: true });
  const audio = { utteranceId: "field", pcm: "AAAAPw==", final: false, speakerRoundId: "round" };
  const recognition = active.transcribe({ ...audio, voiceIds: ["me"] });
  helper.stdout.write('{"text":"Accepted","speakerPassedSpeech":true}\n');
  await expect(recognition).resolves.toEqual({ text: "Accepted", speakerPassedSpeech: true });
  const ending = active.endRound("round");
  helper.stdout.write('{"roundEnded":true}\n');
  await ending;
  expect(helper.requests).toEqual([
    { operation: "enroll", samples },
    { operation: "prepareSpeaker", embeddings: [embedding] },
    { operation: "transcribe", ...audio, vocabulary: [], evidence: true },
    { operation: "endRound", speakerRoundId: "round" },
  ]);
  expect(native.processes).toHaveLength(1);
  active.close();
});

it.each([[], [1], Array(256).fill(0)].map((embedding) => ({ embedding })))(
  "rejects an invalid native enrollment %#",
  async ({ embedding }) => {
    const active = await readyWorker();
    const enrollment = active.enroll(["one"]);
    native.processes[0]!.stdout.write(JSON.stringify({ embedding }) + "\n");
    await expect(enrollment).rejects.toThrow("Invalid response");
  },
);

it("asks for word times only when wanted, and accepts an answer without them", async () => {
  const active = await readyWorker();
  const helper = native.processes[0]!;
  const request = vi.fn();
  helper.stdin.on("data", request);
  const audio = { utteranceId: "field", pcm: "", final: true };
  const words = [{ text: "Here", startMs: 1_200, endMs: 1_480 }];
  const timed = active.transcribe(audio, [], true);
  helper.stdout.write(JSON.stringify({ text: "Here", words }) + "\n");
  await expect(timed).resolves.toEqual({ text: "Here", words });
  expect(JSON.parse(request.mock.lastCall![0].toString())).toMatchObject({ wordTimes: true });
  const plain = active.transcribe(audio);
  helper.stdout.write('{"text":"Here"}\n');
  await expect(plain).resolves.toEqual({ text: "Here" });
  expect(JSON.parse(request.mock.lastCall![0].toString())).not.toHaveProperty("wordTimes");
});

it("drops words that the helper doubts, says why, and rejects impossible numbers", async () => {
  const active = await readyWorker();
  const helper = native.processes[0]!;
  const request = vi.fn();
  helper.stdin.on("data", request);
  const audio = { utteranceId: "field", pcm: "", final: true };
  const evidence = { confidence: 0.2, speech: 0.01 };
  const doubted = active.transcribe(audio);
  helper.stdout.write(JSON.stringify({ text: "Yeah.", evidence }) + "\n");
  await expect(doubted).resolves.toEqual({ text: "", evidence });
  expect(JSON.parse(request.mock.lastCall![0].toString())).toMatchObject({ evidence: true });
  const recording = active.transcribe({ utteranceId: "page", opus: "AAAA", final: true }, [], true);
  const words = [{ text: "Yes.", startMs: 0, endMs: 300 }];
  const sure = { confidence: 0.6, speech: 0.6 };
  helper.stdout.write(JSON.stringify({ text: "Yes.", words, evidence: sure }) + "\n");
  await expect(recording).resolves.toEqual({ text: "Yes.", words, evidence: sure });
  expect(JSON.parse(request.mock.lastCall![0].toString())).toMatchObject({
    opus: "AAAA",
    evidence: true,
  });
  const broken = active.transcribe(audio);
  helper.stdout.write('{"text":"Yeah.","evidence":{"confidence":20,"speech":1}}\n');
  await expect(broken).rejects.toThrow("Invalid response");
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
