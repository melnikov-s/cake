const partOfWord = /[\p{L}\p{N}]/u;
const startsInWord = (text: string) => partOfWord.test(text.charAt(0));
const endsInWord = (text: string) => partOfWord.test(text.charAt(text.length - 1));

function lastPlace(text: string, words: string, end: number) {
  for (let at = text.lastIndexOf(words, end - words.length); at >= 0;) {
    const whole =
      !(startsInWord(words) && endsInWord(text.slice(0, at))) &&
      !(endsInWord(words) && startsInWord(text.slice(at + words.length)));
    if (whole) return at;
    at = at > 0 ? text.lastIndexOf(words, at - 1) : -1;
  }
  return -1;
}

/**
 * What is left of a draft without what was said, in the order in which it was said. Typed text stays.
 * So does a stretch that the user has edited: it is theirs now.
 */
export function withoutSpoken(draft: string, spoken: readonly string[]) {
  let rest = draft;
  let end = draft.length;
  for (const words of spoken.toReversed()) {
    if (!words || words.length > end) continue;
    const at = lastPlace(rest, words, end);
    if (at < 0) continue;
    const before = rest.slice(0, at).replace(/ $/, "");
    const after = rest.slice(at + words.length);
    rest = before ? before + after : after.trimStart();
    end = before.length;
  }
  return rest;
}
