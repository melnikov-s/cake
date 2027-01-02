import type { SpokenWord } from "../../contracts/dictation/dictation-data";
import { isShortCommand, isSpeechInterruption } from "./interruption";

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
/** A phrase of Cake's voice, and when it could be heard. */
export interface VoicedPhrase {
  readonly text: string;
  from: number;
  until: number;
}

const firstMissing = (all: readonly unknown[], some: readonly unknown[]) =>
  all.findIndex((item, index) => item !== some[index]);

/**
 * Separates what the user said from Cake's own voice, if the microphone heard both. `user` is
 * `heard` without the words that Cake has just said, in the same order and close together, and
 * `echoed` is their number. Only for speech that began while the voice could be heard, and
 * `spoken` must be short, a few sentences at most.
 */
export function separateEcho(heard: string, spoken: string): SeparatedSpeech {
  const words = wordsOf(heard).map((word, index) => ({ word, index }));
  const short = words.length < SHORT_WORDS;
  if (!words.length || (short && isShortCommand(heard))) return { user: heard, echoed: 0 };
  const said = wordsOf(spoken);
  let rest = words;
  for (const begin of said.keys()) {
    let place = begin;
    const others = words.filter(({ word }) => {
      const next = said.indexOf(word, place);
      if (next < 0 || next - place > (short ? 0 : SKIPPED_WORDS)) return true;
      place = next + 1;
      return false;
    });
    // Of two that explain as much, the user breaks off the voice more often than the other way round.
    const earlier =
      others.length === rest.length && firstMissing(words, others) < firstMissing(words, rest);
    if (others.length < rest.length || earlier) rest = others;
  }
  const echoed = words.length - rest.length;
  if (!echoed) return { user: heard, echoed };
  if (short) return rest.length ? { user: heard, echoed: 0 } : { user: "", echoed };
  if (echoed >= words.length * ECHO_SHARE) return { user: "", echoed };
  const left = new Set(rest.map(({ index }) => index));
  let index = 0;
  const user = heard
    .split(/\s+/)
    .filter((part) => wordsOf(part).filter(() => left.has(index++)).length > 0)
    .join(" ");
  return { user, echoed };
}

interface OwnWords {
  readonly text: string;
  /** What is left is too little to count yet, but more can follow. */
  readonly undecided: boolean;
}

/** The last sound of the voice takes a moment from the page to the speaker and the microphone. */
const VOICE_TAIL_MS = 300;

/**
 * What the user said of `heard`. Words said while the voice was silent are theirs, whatever they are.
 * Beside a clear echo, a few words more are only what the recognizer made of it, unless more of them
 * follow.
 */
export function withoutVoice(
  { text, words }: { readonly text: string; readonly words?: readonly SpokenWord[] },
  voice: readonly VoicedPhrase[],
  /** The sound right before it was an echo, so each word of the voice is one here too. */
  afterEcho: boolean,
  policy: Parameters<typeof isSpeechInterruption>[1],
): OwnWords {
  let undecided = false;
  const own = (heard: string, phrases: readonly VoicedPhrase[]) => {
    const { user, echoed } = separateEcho(heard, phrases.map((phrase) => phrase.text).join(" "));
    if (echoed < (afterEcho ? 1 : CLEAR_ECHO_WORDS)) return user && heard;
    if (isSpeechInterruption(user, policy)) return user;
    if (user) undecided = true;
    return "";
  };
  if (!words) return { text: voice.length ? own(text, voice) : text, undecided };
  const over = ({ startMs, endMs }: SpokenWord) =>
    voice.filter(({ from, until }) => endMs >= from && startMs <= until + VOICE_TAIL_MS);
  const stretches: { words: string[]; voice: Set<VoicedPhrase> }[] = [];
  for (const word of words) {
    const phrases = over(word);
    const last = stretches.at(-1);
    if (last && last.voice.size > 0 === phrases.length > 0) {
      last.words.push(word.text);
      for (const phrase of phrases) last.voice.add(phrase);
    } else stretches.push({ words: [word.text], voice: new Set(phrases) });
  }
  if (!stretches.some((stretch) => stretch.voice.size)) return { text, undecided };
  const rest = stretches
    .map((stretch) => {
      const said = stretch.words.join(" ");
      return stretch.voice.size ? own(said, [...stretch.voice]) : said;
    })
    .filter(Boolean)
    .join(" ");
  return { text: rest, undecided };
}
