const stopwords = new Set(
  "a an and are as at be by did do does for from had has have how i in is it me of on or our the to use was we were what when where which who why will with would you".split(
    " ",
  ),
);
const PLAIN_WORDS = 24;

export interface TextSearch {
  /** For FTS5's MATCH. Undefined if there is nothing to look for. */
  readonly expression?: string;
  /** What every result has, and what none has, as it was understood. */
  readonly required: readonly string[];
  readonly excluded: readonly string[];
}

/**
 * One term: `+` or `-` directly before a word or quote, then a quoted phrase or anything up to a
 * space. A quote only opens a phrase at the start of a term, so `5"` and `{"a":1}` stay text, and
 * so does one without an end. `--flag` is text too.
 */
const term = /(?<!\S)([+-](?=["“\p{L}\p{N}]))?(?:["“]([^"“”]*)["”](?!["\p{L}\p{N}])|(\S+))/gu;
/** As FTS5's unicode61 tokenizer splits them. */
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}\p{M}\p{Co}]+/gu) ?? [];

/**
 * Reads a query the way web search engines do: words rank by how many of them match, `"a phrase"`
 * and `+word` must match, `-word` must not, and `word*` matches how words start. Anything else is
 * text, so no query is a syntax error.
 */
export function textSearch(query: string): TextSearch {
  const plain = new Map<string, readonly string[]>();
  const required = new Map<string, string>();
  const excluded = new Map<string, string>();
  for (const [, sign, quoted, bare] of query.matchAll(term)) {
    const words = wordsOf(quoted ?? bare ?? "");
    if (!words.length) continue;
    const prefix = bare?.endsWith("*") ? "*" : "";
    const phrase = words.join(" ");
    // Letters and digits only, so nothing in it can end the quotes.
    const match = `"${phrase}"${prefix}`;
    if (sign === "-") excluded.set(match, phrase + prefix);
    else if (sign === "+" || quoted !== undefined) required.set(match, phrase + prefix);
    // A path or a name with hyphens ranks highest as a whole, but its parts count too.
    else plain.set(match, words.length > 1 ? words : []);
  }
  const every = [...plain].flatMap(([match, parts]) => [
    match,
    ...parts.map((word) => `"${word}"`),
  ]);
  const keywords = every.filter((match) => !stopwords.has(match.slice(1, -1)));
  const ranked = [...new Set(keywords.length ? keywords : every)].slice(0, PLAIN_WORDS);
  const must = [...required.keys()].join(" AND ");
  const wanted = must
    ? [must, ...(ranked.length ? [`(${[...required.keys(), ...ranked].join(" OR ")})`] : [])].join(
        " AND ",
      )
    : ranked.join(" OR ");
  return {
    ...(wanted
      ? {
          expression: excluded.size
            ? `(${wanted}) NOT (${[...excluded.keys()].join(" OR ")})`
            : wanted,
        }
      : null),
    required: [...required.values()],
    excluded: [...excluded.values()],
  };
}
