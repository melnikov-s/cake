import { keptWords } from "../../utils/word-alignment";

/** m:ss, the way a recording shows its time. */
export function captureTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Saved drafts can still contain the longer, timestamped form. */
const mark = /\[(\d+)(?: at \d+:\d\d: [^\]\n]*)?\]/g;
const time = /\b\d+:\d\d(?::\d\d)?\b/g;
const note = /^(\d+)\. /gm;
/** A screenshot's part of a draft: its image name on a line of its own, up to an empty line. */
const section = /^[0-9a-z]{3}\.png\n(?:.+(?:\n|$))*/gm;

/** The highest mark number that a draft's text still mentions, or 0. */
export function highestCaptureMark(text: string) {
  return Math.max(
    0,
    ...(text.match(section) ?? []).flatMap((part) =>
      [...part.matchAll(mark), ...part.matchAll(note)]
        .map(([, number]) => Number(number))
        .filter(Number.isSafeInteger),
    ),
  );
}

/** The words of a text and how many of them stand before each mark. */
function placedMarks(text: string) {
  const words: string[] = [];
  const positions: number[] = [];
  let from = 0;
  const read = (part: string) => words.push(...(part.match(/\S+/g) ?? []));
  for (const match of text.matchAll(mark)) {
    read(text.slice(from, match.index));
    positions.push(words.length);
    from = match.index + match[0].length;
  }
  read(text.slice(from));
  return { words, positions };
}

/**
 * Whether a rewrite of a message kept every mark, every time, and the place of each mark between
 * the words. If a kept word crosses a mark, prefer the original.
 */
export function keepsCaptureMarks(before: string, after: string) {
  const same = (pattern: RegExp) =>
    JSON.stringify(before.match(pattern)) === JSON.stringify(after.match(pattern));
  if (!same(mark)) return false;
  const left = placedMarks(before);
  if (!left.positions.length) return true;
  if (!same(time)) return false;
  const right = placedMarks(after);
  const kept = keptWords(left.words, right.words);
  return left.positions.every((position, index) =>
    kept.every(([from, to]) => from < position === to < right.positions[index]!),
  );
}
