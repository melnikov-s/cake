const stopwords = new Set(
  "a an and are as at be by did do does for from had has have how i in is it me of on or our the to use was we were what when where which who why will with would you".split(
    " ",
  ),
);

/** An FTS5 expression that ranks by any of the words, or undefined when there are none.
 * Callers never supply FTS syntax. BM25 rewards text that matches several words. */
export function textSearchQuery(query: string) {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])];
  const keywords = words.filter((word) => !stopwords.has(word));
  return (
    (keywords.length ? keywords : words)
      .slice(0, 24)
      .map((word) => `"${word}"`)
      .join(" OR ") || undefined
  );
}
