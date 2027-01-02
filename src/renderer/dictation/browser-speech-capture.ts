import {
  RECORDED_PACKET_MS,
  RECORDED_SAMPLE_RATE,
} from "../../contracts/dictation/recorded-dictation";
import type { RecordedDictationStore } from "../stores/RecordedDictationStore";
import type { CapturedTake, SpeechCapture, SpeechCaptureSource } from "./speech-capture-source";

const PACKET_SAMPLES = (RECORDED_SAMPLE_RATE / 1_000) * RECORDED_PACKET_MS;
/** A page that comes back from another app needs a moment to connect again. */
const OFFLINE_LIMIT_MS = 15_000;

/**
 * Records in the browser and lets the Mac recognize, as the message box does. `page` outlives every
 * recording, so that the Mac still learns how one ended.
 */
export const browserSpeechCapture = (
  dictation: RecordedDictationStore,
  page: AbortSignal,
): SpeechCaptureSource => ({
  get unavailable() {
    return dictation.unavailable;
  },
  create(signal): SpeechCapture {
    const { recorder } = dictation.props;
    const open = new Set<() => void>();
    return {
      sharesEngine: false,
      claim: () => dictation.yieldMicrophone("A widget"),
      prepare: async () => {},
      clean: (text) => dictation.props.process(text, { signal }),
      end: () => {
        for (const cancel of open) cancel();
      },
      take(): CapturedTake {
        const over = new AbortController();
        let failed = false;
        const speech = dictation.recordedSpeech({
          signal: AbortSignal.any([signal, over.signal]),
          wordTimes: true,
          offlineLimitMs: OFFLINE_LIMIT_MS,
        });
        let shown = speech.transcript;
        const close = (outcome: "transcribed" | "cancelled" | "failed") => {
          if (!open.delete(cancel)) return;
          over.abort();
          speech.close({ outcome, recordedMs: speech.recordedMs }, page);
        };
        const cancel = () => close(failed ? "failed" : "cancelled");
        open.add(cancel);
        return {
          async open(events, opened) {
            try {
              const microphone = await recorder.start(
                {
                  packet(packet, arrival) {
                    if (speech.add(packet)) events.heard(PACKET_SAMPLES, arrival);
                  },
                  level: (level) => events.level(level),
                  interrupted(message) {
                    speech.counts.interruptions += 1;
                    events.interrupted(message);
                  },
                },
                opened,
              );
              return { finish: microphone.stop, stop: microphone.stop };
            } catch (error) {
              if (!opened.aborted) speech.counts.failures += 1;
              throw error;
            }
          },
          due: (closed) => closed || speech.transcript !== shown,
          async read(closed) {
            if (!closed) return { transcript: (shown = speech.transcript), final: false };
            if (!speech.recordedMs) return { final: true };
            try {
              return { transcript: await speech.finish(), final: true };
            } catch (error) {
              failed = true;
              throw error;
            }
          },
          // The page still has every packet, and starts over by itself.
          rewind: () => {},
          release: () => close("transcribed"),
        };
      },
    };
  },
});
