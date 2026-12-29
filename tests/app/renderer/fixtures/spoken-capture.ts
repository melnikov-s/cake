import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { SpokenWord } from "../../../../src/contracts/dictation/dictation-data";
import type { CapturePoint } from "../../../../src/contracts/desktop/screen-capture-data";
import type { ScreenCaptureOverlayStore } from "../../../../src/renderer/stores/ScreenCaptureOverlayStore";
import type { CaptureSpeechFixture } from "../screen-capture-workflow-fixture";

const SAMPLES_PER_MS = 16;
const PACKET_MS = 100;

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
 * the audio it was sent, also when it is sent again.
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
  /** Lets time pass. An open microphone hears it. */
  const wait = (milliseconds: number) =>
    act(async () => {
      for (let passed = 0; passed < milliseconds; passed += PACKET_MS) {
        now += PACKET_MS;
        onAudio?.(new Float32Array(PACKET_MS * SAMPLES_PER_MS).fill((opened - 1) / 100));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return {
    speech,
    recognize,
    transcribeWords,
    wait,
    get listening() {
      return onAudio !== undefined;
    },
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
