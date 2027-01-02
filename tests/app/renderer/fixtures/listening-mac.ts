import { vi } from "vitest";
import type { TimedTranscript } from "../../../../src/contracts/dictation/dictation-data";
import { unframePackets } from "../../../../src/contracts/dictation/opus-packets";
import { RecordedDictationError } from "../../../../src/contracts/dictation/recorded-dictation";
import {
  DETECTOR_FRAME_SAMPLES,
  KEPT_SOUND_SAMPLES,
  STREAM_STEP_SAMPLES,
  type ListenAnswer,
  type RecognizeInput,
} from "../../../../src/contracts/speech/voice-mode-data";
import { ClientError, type Client } from "../../../../src/renderer/client/Client";

const PACKET_SAMPLES = 320;
const KEPT_PACKETS = KEPT_SOUND_SAMPLES / PACKET_SAMPLES;

/** A refusal of the Mac, as a page gets it. */
export const refused = (code: RecordedDictationError["code"], message: string) =>
  new ClientError("rejected", "test", message, "test", {
    cause: new RecordedDictationError({ code, message }),
  });

/**
 * The Mac as a page of the browser app reaches it, with the rules of the real one: it keeps a
 * minute of each sound, skips what it has, and asks for what it lacks.
 */
export function listeningMac(props: {
  speech(packet: Uint8Array): boolean;
  recognize(
    packets: readonly Uint8Array[],
    input: RecognizeInput,
  ): TimedTranscript | Promise<TimedTranscript>;
  /** Throws if the page can't reach the Mac. */
  reached?(): void;
}) {
  const sounds = new Map<string, { from: number; packets: Uint8Array[] }>();
  const mac = {
    sounds,
    /** What it still does before it can take any sound. */
    loading: undefined as Promise<void> | undefined,
    /** Names the allowed voices. */
    voices: undefined as string | undefined,
  };
  const end = ({ from, packets }: { from: number; packets: Uint8Array[] }) =>
    from + packets.length * PACKET_SAMPLES;
  const between = (
    { from, packets }: { from: number; packets: Uint8Array[] },
    start: number,
    to: number,
  ) =>
    packets.slice(
      Math.floor((start - from) / PACKET_SAMPLES),
      Math.ceil((to - from) / PACKET_SAMPLES),
    );
  const listen = vi.fn<Client["voiceMode"]["listen"]>(async (input): Promise<ListenAnswer> => {
    props.reached?.();
    const nothing = { from: input.judged, speech: [] };
    const { loading } = mac;
    if (loading) {
      // The real one answers every three seconds until then.
      await new Promise((resolve) => setImmediate(resolve));
      return { ...nothing, received: input.offset, waitingFor: "model" };
    }
    let sound = sounds.get(input.id);
    if (!sound) {
      const received = input.offset - (input.offset % STREAM_STEP_SAMPLES);
      if (received < input.offset) return { ...nothing, received };
      sounds.set(input.id, (sound = { from: received, packets: [] }));
    }
    const incoming = unframePackets(
      Uint8Array.from(atob(input.packets), (character) => character.charCodeAt(0)),
    )!;
    if (input.offset <= end(sound))
      sound.packets.push(...incoming.slice((end(sound) - input.offset) / PACKET_SAMPLES));
    const received = end(sound);
    const from = Math.max(input.judged, sound.from);
    const speech: boolean[] = [];
    for (let at = from; input.thresholds && at + DETECTOR_FRAME_SAMPLES <= received;) {
      const frame = between(sound, at, at + DETECTOR_FRAME_SAMPLES);
      speech.push(frame.filter((packet) => props.speech(packet)).length > frame.length / 2);
      at += DETECTOR_FRAME_SAMPLES;
    }
    const excess = sound.packets.length - KEPT_PACKETS;
    if (excess > 0) {
      sound.packets.splice(0, excess);
      sound.from += excess * PACKET_SAMPLES;
    }
    return { received, from, speech, ...(mac.voices && { voices: mac.voices }) };
  });
  const recognize = vi.fn<Client["voiceMode"]["recognize"]>(async (input, options) => {
    props.reached?.();
    const sound = sounds.get(input.id);
    if (!sound || end(sound) < input.to || input.start < sound.from)
      throw refused("incomplete", "Cake on your Mac no longer has all of this sound.");
    const interrupted = new Promise<never>((_, reject) =>
      options?.signal?.addEventListener("abort", () => reject(new Error("Interrupted"))),
    );
    return Promise.race([
      interrupted,
      (async () => {
        const answer = await props.recognize(between(sound, input.start, input.to), input);
        props.reached?.();
        return answer;
      })(),
    ]);
  });
  return Object.assign(mac, { listen, recognize });
}
