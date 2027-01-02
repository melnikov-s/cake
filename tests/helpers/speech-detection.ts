import type { TimedTranscript } from "../../src/contracts/dictation/dictation-data";
import type { Client } from "../../src/renderer/client/Client";

/** A recognizer. Mostly the words are enough. */
export type SaysWords = (
  ...request: Parameters<Client["dictation"]["transcribe"]>
) => Promise<string | TimedTranscript>;

export const recognizing =
  (says: SaysWords): Client["dictation"]["transcribe"] =>
  async (...request) => {
    const heard = await says(...request);
    return typeof heard === "string" ? { text: heard } : heard;
  };

/** Deterministic external detector fake. Tests use constant-valued PCM, not real model accuracy. */
export const detectFixtureSpeech: Client["dictation"]["detectSpeech"] = async ({ pcm }) => {
  const bytes = Buffer.from(pcm, "base64");
  let speechSamples = 0;
  for (let offset = 0; offset < bytes.length; offset += 4)
    if (Math.abs(bytes.readFloatLE(offset)) >= 0.015) speechSamples++;
  return speechSamples > bytes.length / 8;
};
