import { isShortCommand } from "./interruption";

/** Fewer words must all match: one of them could be the user's. */
const SHORT_WORDS = 3;
/** The recognizer hears some words of an echo wrong. */
const ECHO_SHARE = 0.75;
/** A wrong word may stand for one or two spoken ones. */
const SKIPPED_WORDS = 2;

/** Without case and punctuation, which the recognizer often changes. */
export const wordsOf = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []).map((word) =>
    word.replace("’", "'"),
  );

/** From this many words on, the voice is really in the microphone. Fewer can be a coincidence. */
export const CLEAR_ECHO_WORDS = 3;

interface SeparatedSpeech {
  readonly user: string;
  readonly echoed: number;
}

/**
 * Separates what the user said from Cake's own voice, if the microphone heard both. `user` is
 * `heard` without the words that Cake has just said, in the same order and close together, and
 * `echoed` is their number. Only for speech that began while the voice could be heard, and
 * `spoken` must be short, a few sentences at most.
 */
export function separateEcho(heard: string, spoken: string): SeparatedSpeech {
  const words = wordsOf(heard);
  const short = words.length < SHORT_WORDS;
  if (!words.length || (short && isShortCommand(heard))) return { user: heard, echoed: 0 };
  const said = wordsOf(spoken);
  let rest = words;
  for (const begin of said.keys()) {
    let place = begin;
    const others = words.filter((word) => {
      const next = said.indexOf(word, place);
      if (next < 0 || next - place > (short ? 0 : SKIPPED_WORDS)) return true;
      place = next + 1;
      return false;
    });
    if (others.length < rest.length) rest = others;
  }
  const echoed = words.length - rest.length;
  if (short) return rest.length ? { user: heard, echoed: 0 } : { user: "", echoed };
  return { user: echoed >= words.length * ECHO_SHARE ? "" : rest.join(" "), echoed };
}
