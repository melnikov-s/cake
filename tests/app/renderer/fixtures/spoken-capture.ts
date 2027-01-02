import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { SpokenWord } from "../../../../src/contracts/dictation/dictation-data";
import type { CapturePoint } from "../../../../src/contracts/desktop/screen-capture-data";
import type { ScreenCaptureOverlayStore } from "../../../../src/renderer/stores/ScreenCaptureOverlayStore";
import type { Client } from "../../../../src/renderer/client/Client";
import type {
  OpusRecorder,
  OpusRecorderEvents,
} from "../../../../src/renderer/dictation/opus-recorder";
import type { CaptureSpeechFixture } from "../screen-capture-workflow-fixture";
import { listeningMac } from "./listening-mac";

const SAMPLES_PER_MS = 16;
const BLOCK_MS = 100;
const OPUS_PACKET_MS = 20;

/** Words spoken one after another, 400 ms each, from a moment of the recording. */
export function spoken(text: string, from: number): SpokenWord[] {
  return text.split(" ").map((word, index) => ({
    text: word,
    startMs: from + index * 400,
    endMs: from + index * 400 + 350,
  }));
}

/** What sounds for 100 ms: which part of which take. */
interface Block {
  readonly take: number;
  readonly index: number;
}
const sampleOf = ({ take, index }: Block) => (take * 10_000 + index + 1) / 1_000_000;
const blockAt = (sample: number): Block => {
  const number = Math.round(sample * 1_000_000) - 1;
  return { take: Math.floor(number / 10_000), index: number % 10_000 };
};
const packetOf = ({ take, index }: Block) => new Uint8Array([0x48, take, index >> 8, index & 255]);
const blockOf = (packet: Uint8Array): Block => ({
  take: packet[1]!,
  index: packet[2]! * 256 + packet[3]!,
});

function samplesOf(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
  return new Float32Array(bytes.buffer);
}

/**
 * One clock for speech and pen. `takes` says what is spoken in each recording, in milliseconds
 * from its start. Somebody who is interrupted goes on with the rest in the next one. The sound says
 * which part of a take it is, so the fake engine recognizes exactly what it was sent, also when it
 * is sent again. The Mac app and the browser app each have their own microphone and transcriber
 * here, and hear the same.
 */
export function spokenCapture(takes: readonly (readonly SpokenWord[])[]) {
  let now = 10_000;
  let onAudio: ((samples: Float32Array) => void) | undefined;
  let ended: (() => void) | undefined;
  let next: Block = { take: -1, index: 0 };
  const openMicrophone = () => {
    const said = (takes[next.take] ?? []).every(({ endMs }) => endMs <= next.index * BLOCK_MS);
    if (said) next = { take: next.take + 1, index: 0 };
  };
  const speaks = ({ take, index }: Block) =>
    (takes[take] ?? []).some(
      ({ startMs, endMs }) => startMs < (index + 1) * BLOCK_MS && endMs > index * BLOCK_MS,
    );
  const speechIn = (pcm: string) => {
    const samples = samplesOf(pcm);
    return samples.filter((sample) => speaks(blockAt(sample))).length > samples.length / 2;
  };
  /** The words in this sound. Each block lasts `milliseconds`. */
  const wordsIn = (blocks: readonly Block[], milliseconds: number) => {
    const first = blocks[0];
    if (!first) return { text: "", words: [] };
    const part = blocks.findIndex(({ index }) => index !== first.index);
    const start = (first.index + 1) * BLOCK_MS - (part < 0 ? blocks.length : part) * milliseconds;
    const end = start + blocks.length * milliseconds;
    const words = (takes[first.take] ?? [])
      .filter(({ startMs, endMs }) => startMs >= start - BLOCK_MS && endMs <= end)
      .map((word) => ({ ...word, startMs: word.startMs - start, endMs: word.endMs - start }));
    return { text: words.map(({ text }) => text).join(" "), words };
  };
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const utterances = new Map<string, Block[]>();
  const recognize: NonNullable<
    NonNullable<CaptureSpeechFixture["dictation"]>["transcribe"]
  > = async ({ utteranceId, pcm }) => {
    // One of sixteen samples is enough to know a millisecond.
    const heard = samplesOf(pcm).filter((_, index) => index % SAMPLES_PER_MS === 0);
    const blocks = [...(utterances.get(utteranceId) ?? []), ...Array.from(heard, blockAt)];
    utterances.set(utteranceId, blocks);
    return wordsIn(blocks, 1);
  };
  const transcribe = vi.fn(recognize);
  const speech = {
    dictation: {
      listVoices: async () => ({ voices: [], selection: null }),
      prepare: async () => {},
      claim: async () => ({ claim: 1 }),
      endRound: async () => {},
      trace: async () => {},
      detectSpeech: async ({ pcm }: { readonly pcm: string }) => speechIn(pcm),
      detectVoices: async ({ pcm }: { readonly pcm: string }) => ({
        verdicts: [speechIn(pcm)],
        others: 0,
        undecided: false,
      }),
      transcribe,
    },
    microphone: {
      open: async (
        listen: (samples: Float32Array) => void,
        _signal: AbortSignal,
        _device: string,
        onEnded: () => void,
      ) => {
        openMicrophone();
        onAudio = listen;
        ended = onEnded;
        const close = () => {
          onAudio = undefined;
        };
        return { stop: close, finish: async () => close(), discardPending: async () => {} };
      },
      devices: async () => [],
    },
  } satisfies CaptureSpeechFixture;
  /** The microphone of the browser. Its compression delivers every block late, as the real one. */
  let recording:
    | { events: OpusRecorderEvents; block: { packets: Uint8Array[]; arrival: number } | undefined }
    | undefined;
  const deliver = (from: NonNullable<typeof recording>) => {
    const { block } = from;
    from.block = undefined;
    for (const packet of block?.packets ?? []) from.events.packet(packet, block!.arrival);
  };
  const browser = {
    /** What the browser answers instead of opening the microphone. */
    refusal: undefined as Error | undefined,
    /** Fails the next requests for the words. */
    failures: [] as Error[],
    reports: [] as Parameters<Client["recordedDictation"]["report"]>[0]["report"][],
  };
  const opusRecorder: OpusRecorder = {
    problem: () => undefined,
    async start(events, signal) {
      if (browser.refusal) throw browser.refusal;
      openMicrophone();
      const own = { events, block: undefined };
      recording = own;
      const stop = async () => {
        if (recording === own) recording = undefined;
        await Promise.resolve();
        deliver(own);
      };
      signal.addEventListener("abort", () => void stop());
      return { stop, pause: async () => {}, resume: () => {} };
    },
  };
  const voiceMode = listeningMac({
    speech: (packet) => speaks(blockOf(packet)),
    recognize: (packets) => {
      const failure = browser.failures.shift();
      if (failure) throw failure;
      return wordsIn(packets.map(blockOf), OPUS_PACKET_MS);
    },
  });
  const recordedDictation: Partial<Client["recordedDictation"]> = {
    report: async ({ report }) => void browser.reports.push(report),
  };
  /** Lets time pass. An open microphone hears it. */
  const wait = (milliseconds: number) =>
    act(async () => {
      for (let passed = 0; passed < milliseconds; passed += BLOCK_MS) {
        now += BLOCK_MS;
        const block = next;
        if (onAudio || recording) next = { ...next, index: next.index + 1 };
        onAudio?.(new Float32Array(BLOCK_MS * SAMPLES_PER_MS).fill(sampleOf(block)));
        if (!recording) continue;
        deliver(recording);
        const packet = packetOf(block);
        recording.block = {
          packets: Array.from({ length: BLOCK_MS / OPUS_PACKET_MS }, () => packet),
          arrival: now,
        };
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  return {
    speech,
    opusRecorder,
    recordedDictation,
    voiceMode,
    browser,
    recognize,
    transcribe,
    wait,
    get listening() {
      return onAudio !== undefined || recording !== undefined;
    },
    /** The page did not run, for example behind another app. Nobody heard anything. */
    sleep: (milliseconds: number) => {
      now += milliseconds;
    },
    /** iOS takes the microphone of a page. */
    interrupt: (message: string) =>
      act(async () => {
        const { events } = recording!;
        deliver(recording!);
        recording = undefined;
        events.interrupted(message);
      }),
    unplug: () => act(async () => ended?.()),
    /** Draws one stroke in 100 ms. */
    async stroke(store: ScreenCaptureOverlayStore, ...points: [CapturePoint, ...CapturePoint[]]) {
      act(() => store.begin(points[0], now));
      await wait(BLOCK_MS);
      act(() => {
        for (const point of points.slice(1)) store.move(point);
        store.end(points.at(-1)!, now);
      });
    },
  };
}

export const circle = (x: number, y: number, radius = 40): [CapturePoint, ...CapturePoint[]] => {
  const at = (index: number) => ({
    x: x + radius * Math.cos((index * Math.PI) / 8),
    y: y + radius * Math.sin((index * Math.PI) / 8),
  });
  return [at(0), ...Array.from({ length: 16 }, (_, index) => at(index + 1))];
};
