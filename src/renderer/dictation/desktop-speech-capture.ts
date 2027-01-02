import { sameVoices, type DictationStore } from "../stores/DictationStore";
import { encodePcm } from "./microphone";
import type { CapturedTake, SpeechCapture, SpeechCaptureSource } from "./speech-capture-source";

type Speech = Pick<DictationStore["props"], "client" | "microphone" | "postProcess">;
type Recognition = Awaited<ReturnType<DictationStore["prepareRecognition"]>>;

const BATCH_SAMPLES = 12_800;
/** The engine takes at most ten seconds at once. */
const MAXIMUM_BATCH_SAMPLES = 8 * 16_000;

/** Says why this Mac can't turn speech into words, before anyone talks to it. */
function speechUnavailable(state: DictationStore["state"]) {
  if (!state) return undefined;
  if (!state.supported) return "Recording needs a Mac with Apple silicon and macOS 14 or later.";
  if (!state.engineAvailable) return "This Cake has no speech engine.";
  if (state.status === "missing")
    return "Install speech recognition in Settings → Voice & Dictation first.";
  if (state.status === "installing") return "Speech recognition is still being installed.";
  return undefined;
}

/** Records on the Mac and recognizes with the engine that dictation uses, while the user talks. */
export const desktopSpeechCapture = (
  speech: Speech,
  dictation: () => DictationStore,
): SpeechCaptureSource => ({
  get unavailable() {
    return speechUnavailable(dictation().state);
  },
  create(signal): SpeechCapture {
    let recognition: Recognition | undefined;
    const endRound = () => {
      const speakerRoundId = recognition?.speakerRoundId;
      if (!speakerRoundId) return;
      recognition = undefined;
      void speech.client.endRound({ speakerRoundId }).catch(() => undefined);
    };
    return {
      sharesEngine: true,
      claim() {
        dictation().pauseCapture("capture-recording");
        dictation().claimCapture();
      },
      async prepare() {
        recognition ??= await dictation().prepareRecognition(signal);
      },
      async clean(text) {
        if (dictation().textProcessingMode !== "utility") return undefined;
        return speech.postProcess(text, { signal });
      },
      end: endRound,
      take(): CapturedTake {
        const chunks: Float32Array[] = [];
        /** The engine's utterance. A new one reads the sound again from the start. */
        let id = crypto.randomUUID();
        let samples = 0;
        let sent = 0;
        /** How much sound the words cover, so that reading it again never shows fewer of them. */
        let covered = 0;
        const rewind = () => {
          id = crypto.randomUUID();
          sent = 0;
          endRound();
          recognition = undefined;
        };
        return {
          async open(events, opened) {
            const session = await speech.microphone
              .open(
                (heard) => {
                  // A late callback from before Pause must not enter the resumed take.
                  if (opened.aborted) return;
                  chunks.push(heard);
                  samples += heard.length;
                  let energy = 0;
                  for (const sample of heard)
                    energy += Number.isFinite(sample) ? sample * sample : 0;
                  events.level(Math.sqrt(energy / heard.length) * 8);
                  events.heard(heard.length, performance.now());
                },
                opened,
                dictation().deviceId,
                () => events.ended("The microphone was disconnected, so the recording stopped."),
              )
              .catch((error: unknown) => {
                throw new Error(
                  `The microphone could not start. ${error instanceof Error ? error.message : String(error)}`,
                  { cause: error },
                );
              });
            return { finish: () => session.finish(), stop: async () => session.stop() };
          },
          due: (closed) => closed || samples - sent >= BATCH_SAMPLES,
          async read(closed) {
            if (!samples) return { final: true };
            // Words of somebody who is not allowed any more must not stay, as in voice mode.
            if (!sameVoices(recognition?.voiceIds ?? null, dictation().allowedVoices)) rewind();
            if (!recognition) return { final: false };
            const utteranceId = id;
            const pcm = cut(chunks, sent, Math.min(MAXIMUM_BATCH_SAMPLES, samples - sent));
            const final = closed && sent + pcm.length === samples;
            const transcript = await speech.client.transcribeWords(
              {
                ...recognition,
                utteranceId,
                pcm: encodePcm([pcm]),
                final,
                discardFilters: dictation().props.preferences.values.dictationDiscardFilters,
              },
              { signal },
            );
            if (id !== utteranceId) return { final: false };
            sent += pcm.length;
            if (final) endRound();
            if (sent < covered) return { final };
            covered = sent;
            return { transcript, final };
          },
          rewind,
          release() {
            chunks.length = 0;
          },
        };
      },
    };
  },
});

function cut(chunks: readonly Float32Array[], from: number, length: number) {
  const result = new Float32Array(length);
  let start = 0;
  for (const chunk of chunks) {
    const first = Math.max(0, from - start);
    const last = Math.min(chunk.length, from + length - start);
    if (first < last) result.set(chunk.subarray(first, last), start + first - from);
    start += chunk.length;
    if (start >= from + length) break;
  }
  return result;
}
