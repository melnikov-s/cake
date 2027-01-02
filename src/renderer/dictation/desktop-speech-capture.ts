import { DETECTOR_FRAME_SAMPLES } from "../../contracts/speech/voice-mode-data";
import { speechRecognitionSettings } from "../../utils/speech-input-settings";
import { desktopHearing, levelMeter } from "../speech/hearing";
import { Stretches } from "../speech/stretches";
import type { DictationStore } from "../stores/DictationStore";
import type { CapturedTake, SpeechCapture, SpeechCaptureSource } from "./speech-capture-source";

type Speech = Pick<DictationStore["props"], "client" | "microphone" | "postProcess">;

/** Recorded sound, and where it is in the take. */
interface Piece {
  readonly from: number;
  readonly length: number;
  readonly samples: Float32Array;
}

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

/**
 * Records on the Mac. The words come as in dictation, but the sound is kept and heard from there: it
 * can begin before the engine is ready, and be heard again after a failure.
 */
export const desktopSpeechCapture = (
  speech: Speech,
  dictation: () => DictationStore,
): SpeechCaptureSource => ({
  get unavailable() {
    return speechUnavailable(dictation().state);
  },
  create(signal): SpeechCapture {
    const allowedVoices = () => dictation().allowedVoices;
    const hearing = desktopHearing({
      recognition: speech.client,
      microphone: speech.microphone,
      deviceId: () => dictation().deviceId,
      prepare: (until) => dictation().prepareRecognition(until),
      allowedVoices,
    });
    /** The allowed voices that the engine is ready for. */
    let prepared: string | undefined;
    const voices = () => JSON.stringify(allowedVoices());
    const forget = () => {
      prepared = undefined;
      hearing.forget?.();
    };
    return {
      sharesEngine: true,
      claim() {
        dictation().pauseCapture("capture-recording");
        dictation().claimCapture();
      },
      async prepare() {
        while (prepared === undefined) {
          const wanted = voices();
          await hearing.prepare({ signal });
          if (wanted === voices()) prepared = wanted;
        }
      },
      async clean(text) {
        if (dictation().textProcessingMode !== "utility") return undefined;
        return speech.postProcess(text, { signal });
      },
      end: forget,
      take(): CapturedTake {
        const chunks: Float32Array[] = [];
        let samples = 0;
        /** How much sound the words cover, so that hearing it again never shows fewer of them. */
        let covered = 0;
        /** Hears the take from its beginning. Another one replaces it to start over. */
        const listen = () => {
          const { values } = dictation().props.preferences;
          const settings = speechRecognitionSettings(values);
          const stretches = new Stretches<Piece>({
            settings: () => settings,
            recognize: ({ sound, ...request }) =>
              hearing.recognize(
                {
                  ...request,
                  sound: sound.map((piece) => piece.samples),
                  settings,
                  discardFilters: dictation().props.preferences.values.dictationDiscardFilters,
                  wordTimes: true,
                },
                { signal },
              ),
            place: ({ from }) => from,
          });
          return {
            detect: hearing.detector(settings.thresholds),
            stretches,
            judged: 0,
            /** Nobody knows yet whose voice is in these. */
            waiting: new Array<Piece>(),
            undecided: false,
            said: stretches.said,
          };
        };
        let listening: ReturnType<typeof listen> | undefined;
        const rewind = () => {
          listening = undefined;
          forget();
        };
        return {
          async open(events, opened) {
            const level = levelMeter((value) => events.level(value));
            const session = await speech.microphone
              .open(
                (heard) => {
                  // A late callback from before Pause must not enter the resumed take.
                  if (opened.aborted) return;
                  chunks.push(heard);
                  samples += heard.length;
                  level(heard);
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
          due: (closed) => closed || samples - (listening?.judged ?? 0) >= DETECTOR_FRAME_SAMPLES,
          async read(closed) {
            if (!samples) return { final: true };
            // Words of somebody who is not allowed any more must not stay, as in voice mode.
            if (prepared !== voices()) rewind();
            if (prepared === undefined) return { final: false };
            const current = (listening ??= listen());
            const { stretches, waiting } = current;
            const length = Math.min(DETECTOR_FRAME_SAMPLES, samples - current.judged);
            if (length === DETECTOR_FRAME_SAMPLES || (closed && length > 0)) {
              const piece = cut(chunks, current.judged, length);
              const heard = await current.detect(piece.samples);
              if (listening !== current) return { final: false };
              current.judged += length;
              waiting.push(piece);
              current.undecided = heard.undecided;
              for (const speaks of heard.verdicts) stretches.hear(waiting.shift()!, speaks);
            }
            const final = closed && current.judged === samples;
            if (final) {
              // No more sound comes that could tell whose voice it is. Recognition checks it again.
              for (const piece of waiting.splice(0)) stretches.hear(piece, current.undecided);
              stretches.finish();
            }
            for (let heard = await stretches.next(); heard; heard = await stretches.next())
              current.said = heard.said;
            if (listening !== current) return { final: false };
            if (final) forget();
            if (current.judged < covered) return { final };
            covered = current.judged;
            const { text, words } = current.said;
            return { transcript: { text, ...(words && { words }) }, final };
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

function cut(chunks: readonly Float32Array[], from: number, length: number): Piece {
  const result = new Float32Array(length);
  let start = 0;
  for (const chunk of chunks) {
    const first = Math.max(0, from - start);
    const last = Math.min(chunk.length, from + length - start);
    if (first < last) result.set(chunk.subarray(first, last), start + first - from);
    start += chunk.length;
    if (start >= from + length) break;
  }
  return { from, length, samples: result };
}
