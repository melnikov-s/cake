import { act } from "@testing-library/react";
import { vi } from "vitest";
import type {
  DictationAudio,
  SpokenWord,
} from "../../../../src/contracts/dictation/dictation-data";
import type { Client } from "../../../../src/renderer/client/Client";
import type { Microphone } from "../../../../src/renderer/dictation/microphone";
import { detectFixtureSpeech } from "../../../helpers/speech-detection";

const STEP_MS = 100;
const SAMPLES_PER_MS = 16;
/** Each word sounds for 300 ms, and 100 ms pass before the next one. */
const WORD_MS = 300;

/**
 * One clock for speech and pen. Every word has a loudness of its own, so the fake engine hears
 * exactly the sound that it was sent, at the time where it is in that sound.
 */
export function liveMicrophone() {
  const vocabulary: string[] = [];
  let listen: ((samples: Float32Array) => void) | undefined;
  let opened = 0;
  let next: string[] = [];
  const heard = new Map<string, Float32Array[]>();
  const recognize = (samples: readonly number[]) => {
    const words: SpokenWord[] = [];
    let last = 0;
    samples.forEach((sample, index) => {
      const at = index / SAMPLES_PER_MS;
      const text = sample ? vocabulary[Math.round((sample - 0.1) * 1_000)]! : undefined;
      if (text && sample !== last) words.push({ text, startMs: at, endMs: at });
      if (text) words[words.length - 1] = { ...words.at(-1)!, endMs: at };
      last = sample;
    });
    const final = words.pop();
    // Parakeet does this too: its last word goes on into the silence.
    return final ? [...words, { ...final, endMs: final.endMs + 500 }] : words;
  };
  const transcribe = ({ utteranceId, pcm }: DictationAudio) => {
    const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
    const chunks = [...(heard.get(utteranceId) ?? []), new Float32Array(bytes.buffer)];
    heard.set(utteranceId, chunks);
    const words = recognize(chunks.flatMap((chunk) => [...chunk]));
    return { text: words.map(({ text }) => text).join(" "), words };
  };
  const microphone: Microphone = {
    open: async (onSamples) => {
      listen = onSamples;
      opened++;
      const stop = () => {
        listen = undefined;
      };
      return { stop, finish: async () => stop(), discardPending: async () => {} };
    },
    devices: async () => [],
  };
  const dictation: Partial<Client["dictation"]> = {
    prepare: async () => {},
    release: async () => {},
    claim: async () => ({ claim: 1 }),
    listVoices: async () => ({ voices: [] }),
    endRound: async () => {},
    trace: async () => {},
    detectSpeech: detectFixtureSpeech,
    transcribe: async (audio) => transcribe(audio).text,
    transcribeWords: async (audio) => transcribe(audio),
  };
  /** Lets time pass. An open microphone hears silence, or what is being said. */
  const wait = async (milliseconds: number) => {
    for (let passed = 0; passed < milliseconds; passed += STEP_MS)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STEP_MS);
        const word = next.shift();
        const level = word ? 0.1 + vocabulary.indexOf(word) / 1_000 : 0;
        listen?.(new Float32Array(STEP_MS * SAMPLES_PER_MS).fill(level));
        await vi.advanceTimersByTimeAsync(0);
      });
  };
  return {
    microphone,
    dictation,
    wait,
    get listening() {
      return listen !== undefined;
    },
    get opened() {
      return opened;
    },
    async say(text: string) {
      const words = text.split(" ");
      for (const word of words) if (!vocabulary.includes(word)) vocabulary.push(word);
      next = words.flatMap((word) => [
        ...Array.from({ length: WORD_MS / STEP_MS }, () => word),
        "",
      ]);
      await wait(next.length * STEP_MS);
    },
  };
}
