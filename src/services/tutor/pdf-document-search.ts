export const TUTOR_PDF_SEARCH_HITS = 4;
const MAX_EXCERPT_CHARACTERS = 240;

// Adapted from Learn Anything's PDF tool context: prefer an exact phrase and
// rank lexical term matches next. Extract around the actual match, not the page opener.
export function tutorPdfSearch(query: string) {
  const compact = (value: string) => value.trim().replace(/\s+/g, " ");
  const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const phrase = new RegExp(escaped(compact(query)), "iu");
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu))].map(
    (term) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(term)}(?![\\p{L}\\p{N}])`, "iu"),
  );
  return (input: string) => {
    const text = compact(input);
    const exact = phrase.exec(text);
    const matches = exact ? [] : terms.map((term) => term.exec(text));
    if (!exact && (!matches.length || matches.some((match) => !match))) return null;
    const index = exact?.index ?? Math.min(...matches.map((match) => match?.index ?? Infinity));
    const score = exact ? 10 : 1;
    // Always omit part of each source page; for tiny pages only return the location.
    const length = Math.min(MAX_EXCERPT_CHARACTERS, Math.floor(text.length / 2));
    if (length < 24) return { score, excerpt: "" };
    const start = Math.max(0, index - Math.floor(length / 4));
    const end = Math.min(text.length, start + length);
    return {
      score,
      excerpt: `${start ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`,
    };
  };
}
