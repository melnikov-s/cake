import type { SpeechInputPreferences } from "../../utils/speech-input-settings";

const wordsOf = (text: string) => text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];

/** A leading "stop" or "wait". */
export function isShortCommand(text: string): boolean {
  const words = wordsOf(text).map((word) => word.toLowerCase());
  const command = words[0] === "please" ? words[1] : words[0];
  return command === "stop" || command === "wait";
}

/** Acknowledgments are not requests for the floor; explicit leading commands are. */
export function isSpeechInterruption(
  text: string,
  policy: Pick<SpeechInputPreferences, "interruptionWords" | "shortCommands">,
): boolean {
  return (
    wordsOf(text).length >= policy.interruptionWords ||
    (policy.shortCommands && isShortCommand(text))
  );
}
