import { DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS } from "../application/application-data";

/** Count Unicode code points (including whitespace), not UTF-16 code units. */
export function meetsDictationCleanupMinimum(
  text: string,
  minimum = DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS,
): boolean {
  return Boolean(text.trim()) && Array.from(text).length >= minimum;
}
