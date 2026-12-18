export function modelSearchTerms(text: string): string[] {
  return (
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/\p{L}+|\p{N}+(?:[\p{P}\s]+\p{N}+)*/gu)
      ?.map((term) => term.replace(/[\p{P}\s]+/gu, ".")) ?? []
  );
}

function oneEditApart(left: string, right: string): boolean {
  if (left.length < right.length) return oneEditApart(right, left);
  if (left.length - right.length > 1) return false;
  let index = 0;
  while (index < right.length && left[index] === right[index]) index++;
  if (left.length !== right.length) return left.slice(index + 1) === right.slice(index);
  return (
    left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] &&
      left[index + 1] === right[index] &&
      left.slice(index + 2) === right.slice(index + 2))
  );
}

function wordPenalty(word: string, term: string, allowTypo: boolean): number {
  if (word === term) return 0;
  // Version prefixes match only on component boundaries: 6.3 can find 6.3.1, not 6.30 or 6.2.
  if (/^\p{N}/u.test(term)) return word.startsWith(`${term}.`) ? 1 : Infinity;
  if (word.startsWith(term)) return 1;
  if (word.includes(term)) return 2;
  // Avoid fuzzy matches on short acronyms, or on provider and reasoning qualifiers.
  if (allowTypo && term.length >= 4 && word.length >= 4 && oneEditApart(word, term)) return 3;
  return Infinity;
}

interface SearchFields {
  names: readonly string[];
  qualifiers: readonly string[];
}

export function rankModelMatches<T>(
  entries: readonly T[],
  terms: readonly string[],
  fieldsFor: (entry: T) => SearchFields,
): T[] {
  const query = terms.join(" ");
  return (
    entries
      .flatMap((entry) => {
        const { names, qualifiers } = fieldsFor(entry);
        const nameFields = names.map(modelSearchTerms);
        const words = nameFields.flat();
        const qualifierWords = qualifiers.flatMap(modelSearchTerms);
        let worst = 0;
        let total = 0;
        for (const term of terms) {
          let penalty = Infinity;
          for (const word of words) penalty = Math.min(penalty, wordPenalty(word, term, true));
          for (const word of qualifierWords)
            penalty = Math.min(penalty, wordPenalty(word, term, false));
          if (penalty === Infinity) return [];
          worst = Math.max(worst, penalty);
          total += penalty;
        }
        // Prefer an exact or contiguous name/ID among otherwise equally close token matches.
        let phrase = 3;
        for (const field of nameFields) {
          const text = field.join(" ");
          if (text === query) phrase = 0;
          else if (text.startsWith(`${query} `)) phrase = Math.min(phrase, 1);
          else if (` ${text} `.includes(` ${query} `)) phrase = Math.min(phrase, 2);
        }
        return [{ entry, worst, total, phrase }];
      })
      // Stable sort retains catalog order on ties, including across providers.
      .sort((a, b) => a.worst - b.worst || a.total - b.total || a.phrase - b.phrase)
      .map(({ entry }) => entry)
  );
}
