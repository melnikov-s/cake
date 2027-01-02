import {
  RECORDED_PACKET_MS,
  RECORDED_SAMPLE_RATE,
} from "../../contracts/dictation/recorded-dictation";
import type { RecordedDictationStore } from "../stores/RecordedDictationStore";
import { RecordingUpload } from "./recording-upload";
import type { CapturedTake, SpeechCapture, SpeechCaptureSource } from "./speech-capture-source";

const PACKET_SAMPLES = (RECORDED_SAMPLE_RATE / 1_000) * RECORDED_PACKET_MS;
/** A page that comes back from another app needs a moment to connect again. */
const OFFLINE_LIMIT_MS = 15_000;

/**
 * Records in the browser and lets the Mac recognize, as the message box does. The words come when
 * the take is over. `page` outlives every recording, so that the Mac still learns how one ended.
 */
export const browserSpeechCapture = (
  dictation: RecordedDictationStore,
  page: AbortSignal,
): SpeechCaptureSource => ({
  get unavailable() {
    return dictation.unavailable;
  },
  create(signal): SpeechCapture {
    const { client, connection, recorder } = dictation.props;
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
        let listening = false;
        let failed = false;
        const upload = new RecordingUpload({
          client,
          connection,
          signal: AbortSignal.any([signal, over.signal]),
          listening: () => listening,
          wordTimes: true,
          offlineLimitMs: OFFLINE_LIMIT_MS,
        });
        const close = (outcome: "transcribed" | "cancelled" | "failed") => {
          if (!open.delete(cancel)) return;
          over.abort();
          upload.close({ outcome, recordedMs: upload.recordedMs }, page);
        };
        const cancel = () => close(failed ? "failed" : "cancelled");
        open.add(cancel);
        /** What waits for more sound can go out now. */
        const quiet = () => {
          listening = false;
          upload.upload();
        };
        return {
          async open(events, opened) {
            listening = true;
            const opening = recorder.start(
              {
                packet(packet, arrival) {
                  if (!upload.add(packet)) return;
                  upload.upload();
                  events.heard(PACKET_SAMPLES, arrival);
                },
                level: (level) => events.level(level),
                interrupted(message) {
                  upload.counts.interruptions += 1;
                  quiet();
                  events.interrupted(message);
                },
              },
              opened,
            );
            // Loads the speech model while the user starts to talk.
            upload.upload();
            try {
              const microphone = await opening;
              const stop = () => microphone.stop().finally(quiet);
              return { finish: stop, stop };
            } catch (error) {
              if (!opened.aborted) upload.counts.failures += 1;
              quiet();
              throw error;
            }
          },
          due: (closed) => closed,
          async read() {
            if (!upload.recordedMs) return { final: true };
            try {
              return { transcript: await upload.finish(), final: true };
            } catch (error) {
              failed = true;
              throw error;
            }
          },
          // Cake starts over by itself, and the page still has every packet.
          rewind: () => {},
          release: () => close("transcribed"),
        };
      },
    };
  },
});
