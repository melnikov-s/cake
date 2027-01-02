import type { SpeechEvidence, TimedTranscript } from "../contracts/dictation/dictation-data";

/**
 * The recognizer makes a word or two of a cough, a sip or a knock, most often "Yeah." Neither its own
 * confidence nor the sound alone tells them from a real short answer, but together they do: the odds
 * of both are multiplied. Measured in docs/development/conversation-mode.md.
 */
const LEAST_ODDS = 0.1;

/** Whether nobody said these words. Without evidence they count as said. */
export const isInvented = (evidence: SpeechEvidence | undefined) =>
  evidence !== undefined &&
  evidence.confidence * evidence.speech <
    LEAST_ODDS * (1 - evidence.confidence) * (1 - evidence.speech);

/** What was said, for dictation, recordings and voice mode alike. `evidence` still tells why not. */
export const withoutInvented = <Heard extends TimedTranscript>(heard: Heard): Heard =>
  isInvented(heard.evidence) ? { ...heard, text: "", ...(heard.words && { words: [] }) } : heard;
