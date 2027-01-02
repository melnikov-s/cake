import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { SpokenWord } from "../../../../src/contracts/dictation/dictation-data";
import type { CapturePoint } from "../../../../src/contracts/desktop/screen-capture-data";
import type { ScreenCaptureOverlayStore } from "../../../../src/renderer/stores/ScreenCaptureOverlayStore";
import { unframePackets } from "../../../../src/contracts/dictation/opus-packets";
import type { Client } from "../../../../src/renderer/client/Client";
import type {
  OpusRecorder,
  OpusRecorderEvents,
} from "../../../../src/renderer/dictation/opus-recorder";
import type { CaptureSpeechFixture } from "../screen-capture-workflow-fixture";

const SAMPLES_PER_MS = 16;
const PACKET_MS = 100;
const OPUS_PACKET_MS = 20;

/** Words spoken one after another, 400 ms each, from a moment of the recording. */
export function spoken(text: string, from: number): SpokenWord[] {
  return text.split(" ").map((word, index) => ({
    text: word,
    startMs: from + index * 400,
    endMs: from + index * 400 + 350,
  }));
}

function samplesOf(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
  return new Float32Array(bytes.buffer);
}

/**
 * One clock for speech and pen. `takes` says what is spoken in each recording, in milliseconds
 * from its start. The audio carries the number of its take, so the fake engine recognizes exactly
 * the audio it was sent, also when it is sent again. The Mac app and the browser app each have
 * their own microphone and transcriber here, and hear the same.
 */
export function spokenCapture(takes: readonly (readonly SpokenWord[])[]) {
  let now = 10_000;
  let opened = 0;
  let onAudio: ((samples: Float32Array) => void) | undefined;
  let ended: (() => void) | undefined;
  const heard = new Map<string, { take: number; samples: number }>();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const recognize: NonNullable<
    NonNullable<CaptureSpeechFixture["dictation"]>["transcribeWords"]
  > = async ({ utteranceId, pcm }) => {
    const samples = samplesOf(pcm);
    const known = heard.get(utteranceId) ?? {
      take: Math.round((samples[0] ?? 0) * 100),
      samples: 0,
    };
    const { take, samples: total } = { ...known, samples: known.samples + samples.length };
    heard.set(utteranceId, { take, samples: total });
    const words = (takes[take] ?? []).filter(({ endMs }) => endMs <= total / SAMPLES_PER_MS);
    return { text: words.map(({ text }) => text).join(" "), words };
  };
  const transcribeWords = vi.fn(recognize);
  const speech = {
    dictation: {
      listVoices: async () => ({ voices: [], selection: null }),
      prepare: async () => {},
      claim: async () => ({ claim: 1 }),
      endRound: async () => {},
      trace: async () => {},
      transcribeWords,
    },
    microphone: {
      open: async (
        listen: (samples: Float32Array) => void,
        _signal: AbortSignal,
        _device: string,
        onEnded: () => void,
      ) => {
        opened++;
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
    reports: [] as Parameters<Client["recordedDictation"]["close"]>[0]["report"][],
  };
  const opusRecorder: OpusRecorder = {
    problem: () => undefined,
    async start(events, signal) {
      if (browser.refusal) throw browser.refusal;
      opened++;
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
  /** The Mac as the browser reaches it. */
  const uploads = new Map<string, Uint8Array[]>();
  const receive = ({ id, offset, packets }: { id: string; offset: number; packets: string }) => {
    const kept = uploads.get(id) ?? [];
    uploads.set(id, kept);
    const incoming = unframePackets(Uint8Array.from(atob(packets), (c) => c.charCodeAt(0)))!;
    kept.push(...incoming.slice(kept.length - offset));
    return kept;
  };
  const recordedDictation = {
    append: vi.fn<Client["recordedDictation"]["append"]>(async (part) => ({
      received: receive(part).length,
    })),
    finish: vi.fn<Client["recordedDictation"]["finish"]>(async ({ wordTimes, ...part }) => {
      const kept = receive(part);
      const failure = browser.failures.shift();
      if (failure) throw failure;
      const words = (takes[kept[0]?.[1] ?? 0] ?? []).filter(
        ({ endMs }) => endMs <= kept.length * OPUS_PACKET_MS,
      );
      return { text: words.map(({ text }) => text).join(" "), ...(wordTimes && { words }) };
    }),
    close: async ({ id, report }) => {
      uploads.delete(id);
      browser.reports.push(report);
    },
  } satisfies Partial<Client["recordedDictation"]>;
  /** Lets time pass. An open microphone hears it. */
  const wait = (milliseconds: number) =>
    act(async () => {
      for (let passed = 0; passed < milliseconds; passed += PACKET_MS) {
        now += PACKET_MS;
        onAudio?.(new Float32Array(PACKET_MS * SAMPLES_PER_MS).fill((opened - 1) / 100));
        if (!recording) continue;
        deliver(recording);
        const packet = new Uint8Array([0x48, opened - 1]);
        recording.block = {
          packets: Array.from({ length: PACKET_MS / OPUS_PACKET_MS }, () => packet),
          arrival: now,
        };
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  return {
    speech,
    opusRecorder,
    recordedDictation,
    browser,
    recognize,
    transcribeWords,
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
      await wait(PACKET_MS);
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
