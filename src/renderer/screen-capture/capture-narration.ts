import { captureMarkText, captureTime } from "../../contracts/desktop/capture-text";
import {
  captureAnnotationText,
  numberedCaptureDrawings,
  type CaptureRect,
} from "../../contracts/desktop/screen-capture-data";
import type { SpokenWord } from "../../contracts/dictation/dictation-data";
import { keptWords } from "../../utils/word-alignment";
import { describeCaptureMark, type CaptureMark } from "./capture-marks";

/** A pause this long starts a new line, so that the words after it get their own time. */
const LINE_PAUSE_MS = 2_000;
/** A mark drawn further than this from any words stands on a line of its own. */
const NEARBY_MS = 3_000;

export type NarrationItem =
  | { readonly kind: "word"; readonly word: SpokenWord; readonly index: number }
  | { readonly kind: "mark"; readonly mark: CaptureMark };
export interface NarrationLine {
  readonly at: number;
  readonly items: readonly NarrationItem[];
}

const wordMiddle = (word: SpokenWord) => (word.startMs + word.endMs) / 2;
export const beforeWord = (word: SpokenWord) => word.startMs - 1;
export const afterWord = (word: SpokenWord) => wordMiddle(word);

/**
 * The spoken words as sentences, with each mark where its drawing began. A mark between two
 * sentences joins the nearer one, because people say "this here" before or after they circle it.
 */
export function layoutNarration(
  words: readonly SpokenWord[],
  marks: readonly CaptureMark[],
): NarrationLine[] {
  const sentences: { from: number; to: number }[] = [];
  let from = 0;
  words.forEach((word, index) => {
    const next = words[index + 1];
    if (!next || /[.?!…]["'”’)]*$/.test(word.text) || next.startMs - word.endMs >= LINE_PAUSE_MS) {
      sentences.push({ from, to: index + 1 });
      from = index + 1;
    }
  });
  const lines = sentences.map((sentence) => ({
    ...sentence,
    marks: new Map<number, CaptureMark[]>(),
  }));
  const alone: NarrationLine[] = [];
  const spoken = marks
    .flatMap((mark) => (mark.drawn ? [{ mark, drawn: mark.drawn }] : []))
    .map(({ mark, drawn }) => ({
      mark,
      start: mark.spokenAt ?? drawn.start,
      end: mark.spokenAt ?? drawn.end,
    }))
    .sort((a, b) => a.start - b.start || a.mark.number - b.mark.number);
  for (const { mark, start, end } of spoken) {
    const following = words.findIndex((word) => wordMiddle(word) > start);
    const gap = following < 0 ? words.length : following;
    const inside = lines.find((line) => line.from < gap && gap < line.to);
    const before = lines.find((line) => line.to === gap);
    const after = lines.find((line) => line.from === gap);
    const sinceBefore = before ? start - words[gap - 1]!.endMs : Infinity;
    const untilAfter = after ? words[gap]!.startMs - end : Infinity;
    const line = inside ?? (Math.max(0, sinceBefore) <= Math.max(0, untilAfter) ? before : after);
    if (!line || (!inside && Math.min(sinceBefore, untilAfter) > NEARBY_MS))
      alone.push({ at: start, items: [{ kind: "mark", mark }] });
    else line.marks.set(gap, [...(line.marks.get(gap) ?? []), mark]);
  }
  return [
    ...alone,
    ...lines.map((line): NarrationLine => {
      const items: NarrationItem[] = [];
      const add = (gap: number) => {
        for (const mark of line.marks.get(gap) ?? []) items.push({ kind: "mark", mark });
      };
      for (let index = line.from; index < line.to; index++) {
        add(index);
        items.push({ kind: "word", word: words[index]!, index });
      }
      add(line.to);
      const first = items[0];
      const at = words[line.from]!.startMs;
      return {
        at:
          first?.kind === "mark"
            ? Math.min(at, first.mark.spokenAt ?? first.mark.drawn?.start ?? at)
            : at,
        items,
      };
    }),
  ].sort((a, b) => a.at - b.at);
}

/**
 * Gives cleaned-up words the times of the recognized words they stand for. Kept words keep their
 * time; new ones share the time of what they replaced. So marks stay where they were drawn.
 */
export function retimeWords(heard: readonly SpokenWord[], cleaned: string): readonly SpokenWord[] {
  const texts = cleaned.match(/\S+/g) ?? [];
  const first = heard[0];
  const last = heard.at(-1);
  if (!texts.length || !first || !last) return heard;
  const kept = keptWords(
    heard.map(({ text }) => text),
    texts,
  );
  const result: SpokenWord[] = [];
  let source = 0;
  let next = 0;
  for (const [from, to] of [...kept, [heard.length, texts.length] as const]) {
    const added = texts.slice(next, to);
    if (added.length) {
      const start = heard[source]?.startMs ?? last.endMs;
      const replaced = from > source ? heard[from - 1]!.endMs : (heard[from]?.startMs ?? start);
      const begin = from > source ? start : (heard[source - 1]?.endMs ?? first.startMs);
      const step = Math.max(0, replaced - begin) / added.length;
      added.forEach((text, index) =>
        result.push({
          text,
          startMs: begin + index * step,
          endMs: begin + (index + 1) * step,
        }),
      );
    }
    const word = heard[from];
    const text = texts[to];
    if (word && text !== undefined) result.push({ ...word, text });
    source = from + 1;
    next = to + 1;
  }
  return result;
}

const list = (numbers: readonly number[]) =>
  numbers.length < 2
    ? numbers.join("")
    : `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;

/** Everything that was said and drawn, as the session receives it. */
export function captureNarrationText({
  words,
  untimed,
  marks,
  rect,
  region,
}: {
  words: readonly SpokenWord[];
  /** Speech for which the engine gave no word times. */
  untimed: string;
  marks: readonly CaptureMark[];
  /** The part of the screenshot that is sent, if not all of it. */
  rect: CaptureRect | undefined;
  region: CaptureRect;
}) {
  const markText = (mark: CaptureMark) =>
    captureMarkText(
      mark.number,
      mark.drawn!.start,
      numberedCaptureDrawings(mark.drawings, rect).length
        ? describeCaptureMark(mark, region)
        : "outside this crop",
    );
  const lines = layoutNarration(words, marks).map(({ at, items }) => {
    let text = "";
    let ending = "";
    for (const item of items) {
      if (item.kind === "mark") text += `${text && " "}${markText(item.mark)}`;
      else {
        // The full stop goes after a mark that ends the sentence.
        const [, word = "", punctuation = ""] =
          /^(.*?)([.,;:?!…]*["'”’)]*)$/.exec(item.word.text) ?? [];
        text += `${ending}${text && " "}${word}`;
        ending = punctuation;
      }
    }
    return `${captureTime(at)} ${text}${ending}`;
  });
  const spokenMarks = marks.some((mark) => mark.drawn);
  const notes = captureAnnotationText(
    marks.flatMap((mark) =>
      mark.drawn ? [] : mark.drawings.map((drawing) => ({ ...drawing, number: mark.number })),
    ),
    rect,
  );
  return [
    lines.length || untimed
      ? `Said while drawing on it.${spokenMarks ? " Each [mark] is where its drawing began." : ""}`
      : "",
    untimed &&
      `${untimed}${spokenMarks ? "\n(No word times, so the marks are listed below.)" : ""}`,
    ...lines,
    notes,
  ]
    .filter(Boolean)
    .join("\n");
}

export const closeUpText = (name: string, marks: readonly number[]) =>
  `${name}, a close-up of ${marks.length === 1 ? "mark" : "marks"} ${list(marks)}`;
