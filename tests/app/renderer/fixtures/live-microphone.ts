import { act } from "@testing-library/react";
import { vi } from "vitest";
import type {
  DictationAudio,
  DictationVoiceList,
  SpeechEvidence,
  SpokenWord,
  TimedTranscript,
} from "../../../../src/contracts/dictation/dictation-data";
import {
  withoutDiscarded,
  type DictationDiscardFilter,
} from "../../../../src/contracts/dictation/discard-filters";
import { unframePackets } from "../../../../src/contracts/dictation/opus-packets";
import { RecordedDictationError } from "../../../../src/contracts/dictation/recorded-dictation";
import {
  DETECTOR_FRAME_SAMPLES,
  STREAM_STEP_SAMPLES,
} from "../../../../src/contracts/speech/voice-mode-data";
import { ClientError, type Client } from "../../../../src/renderer/client/Client";
import type { Microphone } from "../../../../src/renderer/dictation/microphone";
import type {
  OpusRecorder,
  OpusRecorderEvents,
} from "../../../../src/renderer/dictation/opus-recorder";
import { withoutInvented } from "../../../../src/utils/invented-words";
import { detectFixtureSpeech } from "../../../helpers/speech-detection";

const STEP_MS = 100;
const SAMPLES_PER_MS = 16;
/** Each word sounds for 300 ms, and 100 ms pass before the next one. */
const WORD_MS = 300;
const PACKET_SAMPLES = 320;
const PACKETS_PER_STEP = (STEP_MS * SAMPLES_PER_MS) / PACKET_SAMPLES;

/** So many frames after speech the engine knows whose voice it was. */
const VOICE_KNOWN_AFTER = 3;

const lost = () => new ClientError("transport", "test", "The connection was lost.", "test");

/**
 * One clock for speech and pen. Every word has a loudness of its own, so the fake engine hears
 * exactly the sound that it was sent, at the time where it is in that sound. A desktop window and
 * the browser app each have their own microphone and engine here, and hear the same.
 */
export function liveMicrophone() {
  const vocabulary: string[] = [];
  const evidence = new Map<string, SpeechEvidence>();
  /** Words of somebody else than the user. */
  const foreign = new Set<number>();
  const level = (word: string) => 0.1 + vocabulary.indexOf(word) / 1_000;
  const wordAt = (sample: number) => Math.round((sample - 0.1) * 1_000);
  /** The setting Allowed voices, which the Mac keeps for every window and device. */
  const voices: { library: DictationVoiceList; locked?: string; failure?: string } = {
    library: { voices: [] },
  };
  /** Verdicts from this frame on, until one is not known yet. As the real engine, in order. */
  const verdictsOf = (frames: readonly (readonly number[])[], everyone: boolean) => {
    const verdicts: boolean[] = [];
    let others = 0;
    for (const [index, frame] of frames.entries()) {
      const spoken = frame.filter(Boolean);
      const speech = spoken.length > DETECTOR_FRAME_SAMPLES / 2;
      if (speech && !everyone && index + VOICE_KNOWN_AFTER >= frames.length) break;
      const allowed = everyone || spoken.some((sample) => !foreign.has(wordAt(sample)));
      if (speech && !allowed) others++;
      verdicts.push(speech && allowed);
    }
    return { verdicts, others, undecided: verdicts.length < frames.length };
  };
  const unheardOf = (samples: readonly number[]) =>
    samples.map((sample) => (foreign.has(wordAt(sample)) ? 0 : sample));
  let listen: ((samples: Float32Array) => void) | undefined;
  let opened = 0;
  let next: string[] = [];
  const heard = new Map<string, Float32Array[]>();
  const recognize = (samples: readonly number[]) => {
    const words: SpokenWord[] = [];
    let last = 0;
    samples.forEach((sample, index) => {
      const at = index / SAMPLES_PER_MS;
      const text = sample ? vocabulary[wordAt(sample)]! : undefined;
      if (text && sample !== last) words.push({ text, startMs: at, endMs: at });
      if (text) words[words.length - 1] = { ...words.at(-1)!, endMs: at };
      last = sample;
    });
    const final = words.pop();
    // Parakeet does this too: its last word goes on into the silence.
    return final ? [...words, { ...final, endMs: final.endMs + 500 }] : words;
  };
  /** Like the real engine, it says nothing about more than three words. */
  const transcript = (words: readonly SpokenWord[]): TimedTranscript => {
    const doubted = words.length <= 3 ? words.find(({ text }) => evidence.has(text)) : undefined;
    return {
      text: words.map(({ text }) => text).join(" "),
      words,
      ...(doubted && { evidence: evidence.get(doubted.text)! }),
    };
  };
  /** The discard filters that the Mac has for its browsers. */
  const filters: { discard: DictationDiscardFilter[] } = { discard: [] };
  const transcribe = (audio: DictationAudio) => {
    const { utteranceId, pcm, voiceIds } = audio;
    const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
    const chunks = [...(heard.get(utteranceId) ?? []), new Float32Array(bytes.buffer)];
    heard.set(utteranceId, chunks);
    const samples = chunks.flatMap((chunk) => [...chunk]);
    const words = recognize(voiceIds ? unheardOf(samples) : samples);
    // The Mac drops what nobody said before any window gets it.
    return withoutDiscarded(withoutInvented(transcript(words)), audio);
  };
  const undecided = new Map<string, number[][]>();
  let prepared = 0;
  /** The device takes this long to open the microphone. */
  const device: { opening?: Promise<void> } = {};
  const microphone: Microphone = {
    open: async (onSamples) => {
      await device.opening;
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
    listVoices: async () => {
      if (voices.locked) throw new Error(voices.locked);
      return voices.library;
    },
    prepareSpeaker: async () => {
      if (voices.failure) throw new ClientError("rejected", "test", voices.failure, "test");
      prepared++;
      return { reused: false };
    },
    endRound: async () => {},
    trace: async () => {},
    detectSpeech: detectFixtureSpeech,
    detectVoices: async ({ captureId, pcm }) => {
      if (voices.failure) throw new ClientError("rejected", "test", voices.failure, "test");
      const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
      const frames = [...(undecided.get(captureId) ?? []), [...new Float32Array(bytes.buffer)]];
      const detection = verdictsOf(frames, false);
      undecided.set(captureId, frames.slice(detection.verdicts.length));
      return detection;
    },
    transcribe: async (audio) => transcribe(audio).text,
    transcribeWords: async (audio) => transcribe(audio),
  };
  /** The microphone of the browser. Its compression holds the last sound back, as the real one. */
  let recording:
    | { events: OpusRecorderEvents; block: Uint8Array[]; arrival: number; paused: boolean }
    | undefined;
  const flush = (from: NonNullable<typeof recording>) => {
    for (const packet of from.block.splice(0)) from.events.packet(packet, from.arrival);
  };
  const opusRecorder: OpusRecorder = {
    problem: () => undefined,
    async start(events, signal) {
      await device.opening;
      signal.throwIfAborted();
      const own = { events, block: [], arrival: 0, paused: false };
      recording = own;
      opened++;
      const stop = async () => {
        if (recording === own) recording = undefined;
        await Promise.resolve();
        flush(own);
      };
      signal.addEventListener("abort", () => void stop());
      return {
        stop,
        async pause() {
          own.paused = true;
          await Promise.resolve();
          flush(own);
        },
        resume() {
          own.paused = false;
        },
      };
    },
  };
  /** The Mac as the browser reaches it. It knows only what it was sent. */
  const sounds = new Map<string, { from: number; packets: Uint8Array[] }>();
  const mac = {
    connected: true,
    /** Loses the answers to the next requests, although the Mac did the work. */
    lostAnswers: 0,
    restart: () => sounds.clear(),
  };
  const overConnection = async <Value>(work: () => Value): Promise<Value> => {
    if (!mac.connected) throw lost();
    const answer = work();
    if (mac.lostAnswers > 0) {
      mac.lostAnswers -= 1;
      throw lost();
    }
    return answer;
  };
  const samplesOf = ({ from, packets }: { from: number; packets: Uint8Array[] }) => ({
    between: (start: number, end: number) =>
      packets
        .slice((start - from) / PACKET_SAMPLES, Math.ceil((end - from) / PACKET_SAMPLES))
        .flatMap((packet) =>
          Array.from({ length: PACKET_SAMPLES }, () =>
            packet[1] ? Math.fround(0.1 + (packet[1] - 1) / 1_000) : 0,
          ),
        ),
    end: from + packets.length * PACKET_SAMPLES,
  });
  const voiceMode = {
    listen: vi.fn<Client["voiceMode"]["listen"]>((input) =>
      overConnection(() => {
        let sound = sounds.get(input.id);
        if (!sound) {
          const received = input.offset - (input.offset % STREAM_STEP_SAMPLES);
          if (received < input.offset) return { received, from: input.judged, speech: [] };
          sounds.set(input.id, (sound = { from: received, packets: [] }));
        }
        const incoming = unframePackets(
          Uint8Array.from(atob(input.packets), (character) => character.charCodeAt(0)),
        )!;
        const { end } = samplesOf(sound);
        if (input.offset <= end)
          sound.packets.push(...incoming.slice((end - input.offset) / PACKET_SAMPLES));
        const { between, end: received } = samplesOf(sound);
        const from = Math.max(input.judged, sound.from);
        if (!input.thresholds) return { received, from, speech: [] };
        if (voices.failure)
          throw new ClientError("rejected", "test", voices.failure, "test", {
            cause: new RecordedDictationError({ code: "unavailable", message: voices.failure }),
          });
        const frames = (start: number) => {
          const all: number[][] = [];
          for (
            let at = start;
            at + DETECTOR_FRAME_SAMPLES <= received;
            at += DETECTOR_FRAME_SAMPLES
          )
            all.push(between(at, at + DETECTOR_FRAME_SAMPLES));
          return all;
        };
        const everyone = !voices.library.selection;
        const { verdicts: speech, undecided: open } = verdictsOf(frames(from), everyone);
        const others = everyone ? 0 : verdictsOf(frames(sound.from), false).others;
        return {
          received,
          from,
          speech,
          ...(others && { others }),
          ...(open && { undecided: true }),
        };
      }),
    ),
    recognize: vi.fn<Client["voiceMode"]["recognize"]>((input) =>
      overConnection(() => {
        const sound = sounds.get(input.id);
        if (!sound || samplesOf(sound).end < input.to || input.start < sound.from)
          throw new ClientError("rejected", "test", "Sound is missing.", "test", {
            cause: new RecordedDictationError({ code: "incomplete", message: "Sound is missing." }),
          });
        const samples = samplesOf(sound).between(input.start, input.to);
        const words = recognize(voices.library.selection ? unheardOf(samples) : samples);
        const { words: timed, ...said } = withoutDiscarded(withoutInvented(transcript(words)), {
          final: input.final,
          discardFilters: filters.discard,
        });
        return { ...said, ...(input.wordTimes && timed && { words: timed }) };
      }),
    ),
  } satisfies Partial<Client["voiceMode"]>;
  /** Lets time pass. An open microphone hears silence, or what is being said. */
  const wait = async (milliseconds: number) => {
    for (let passed = 0; passed < milliseconds; passed += STEP_MS)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STEP_MS);
        const word = next.shift();
        const loudness = word ? level(word) : 0;
        listen?.(new Float32Array(STEP_MS * SAMPLES_PER_MS).fill(loudness));
        if (recording && !recording.paused) {
          recording.events.delivered?.(new Float32Array(STEP_MS * SAMPLES_PER_MS).fill(loudness));
          flush(recording);
          recording.arrival = performance.now();
          recording.block = Array.from(
            { length: PACKETS_PER_STEP },
            () => new Uint8Array([0x48, word ? vocabulary.indexOf(word) + 1 : 0]),
          );
        }
        await vi.advanceTimersByTimeAsync(0);
      });
  };
  const say = async (text: string, proof?: SpeechEvidence) => {
    const words = text.split(" ");
    if (proof) for (const word of words) evidence.set(word, proof);
    for (const word of words) if (!vocabulary.includes(word)) vocabulary.push(word);
    next = words.flatMap((word) => [...Array.from({ length: WORD_MS / STEP_MS }, () => word), ""]);
    await wait(next.length * STEP_MS);
  };
  return {
    voices,
    filters,
    get prepared() {
      return prepared;
    },
    /** Somebody else talks nearby. Use words that the user does not say. */
    async othersSay(text: string) {
      for (const word of text.split(" ")) {
        if (!vocabulary.includes(word)) vocabulary.push(word);
        foreign.add(vocabulary.indexOf(word));
      }
      await say(text);
    },
    device,
    microphone,
    dictation,
    opusRecorder,
    voiceMode,
    mac,
    wait,
    /** iOS takes the microphone of a page, for example for a call. */
    interrupt: () =>
      act(async () => {
        const taken = recording!;
        recording = undefined;
        flush(taken);
        taken.events.interrupted("A call took the microphone.");
        await vi.advanceTimersByTimeAsync(0);
      }),
    get listening() {
      return listen !== undefined || (recording !== undefined && !recording.paused);
    },
    /** The browser records, heard or not. An iPad plays the sound of a page only then. */
    get recording() {
      return recording !== undefined;
    },
    get opened() {
      return opened;
    },
    /** `proof` is what the engine measures of these words, if it is asked about them alone. */
    say,
  };
}
