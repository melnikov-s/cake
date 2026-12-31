import { closeStrayBackticks } from "./stray-backticks";
import { stripPresentationModeReminder } from "../../contracts/conversations/presentation-mode-reminders";
import { speechMarkdown } from "../../utils/speech-code";
import { stripResponseModeReminder } from "../../contracts/conversations/response-mode-reminders";

export interface SpokenPhrases {
  readonly phrases: readonly string[];
  readonly consumedCharacters: number;
}
const spoken = (text: string) =>
  stripResponseModeReminder(stripPresentationModeReminder(text))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+([.!?])/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+]\s+|\d+\.\s+)/gm, "")
    .replace(/\s+/g, " ")
    .trim();

const tableDelimiter = /^\s*(?=[^\n]*\|)\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** Scan cumulative raw text, including earlier fences, so offsets retain markup context. */
export function takeSpokenPhrases(
  text: string,
  consumedCharacters: number,
  final: boolean,
  /** The agent went on to something else, such as a tool call. The last sentence is whole, but the
   * message is not settled, so markup that is still open waits. */
  ended = final,
): SpokenPhrases {
  const phrases: string[] = [];
  const rawLength = text.length;
  text = stripResponseModeReminder(text);
  // Preserve raw offsets. Never flush an unfinished code span as prose, even
  // when the turn ends mid-token.
  text = text.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, (value) =>
    value.replace(/[^\n]/g, " "),
  );
  const withoutPresentation = stripPresentationModeReminder(text);
  const ticks = closeStrayBackticks(text, final);
  text = speechMarkdown(ticks.text).prose;
  // An open span may still turn out to be prose, so nothing after it is consumed yet.
  const limit = ticks.openAt < 0 ? text.length : ticks.openAt;
  const presentationOffset = text.length - withoutPresentation.length;
  let consumed = Math.max(presentationOffset, Math.min(consumedCharacters, text.length));
  let proseStart = consumed;
  const emit = (end: number) => {
    if (end <= consumed || end > limit) return;
    const value = spoken(text.slice(Math.max(proseStart, consumed), end));
    for (let offset = 0; offset < value.length;) {
      let size = Math.min(2000, value.length - offset);
      if (size === 2000) {
        const space = value.lastIndexOf(" ", offset + size);
        if (space > offset) size = space - offset;
      }
      const phrase = value.slice(offset, offset + size).trim();
      // An engine returns no audio for punctuation alone, which would end voice mode.
      if (/[\p{L}\p{N}]/u.test(phrase)) phrases.push(phrase);
      offset += size;
    }
    consumed = end;
    proseStart = end;
  };
  let lineStart = 0;
  let table = false;
  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    const complete = newline >= 0;
    const end = complete ? newline + 1 : text.length;
    const line = text.slice(lineStart, end);
    if (!line.includes("|")) table = false;
    else if (!table) {
      if (/^\s*\|/.test(line) || tableDelimiter.test(line)) table = true;
      else if (end > consumed) {
        // Only the next line tells a table heading from prose that has a pipe in it.
        const nextEnd = text.indexOf("\n", end);
        const next = text.slice(end, nextEnd < 0 ? undefined : nextEnd);
        if (!final && (!complete || (nextEnd < 0 && /^[\s|:-]*$/.test(next)))) break;
        table = tableDelimiter.test(next);
      }
    }
    if (table || /^(?: {4}|\t)/.test(line)) {
      if ((!complete && !final) || end > limit) break;
      if (lineStart >= consumed) emit(lineStart);
      if (end > consumed) {
        consumed = end;
        proseStart = end;
      }
    } else if (end > consumed) {
      // Do not commit markup that could still be a fence, table, link or presentation tag.
      const rawStart = Math.max(lineStart, consumed);
      const raw = text.slice(rawStart, end);
      if (!complete && !final && (/^\s*[`~|]/.test(raw) || raw.includes("<system-reminder>")))
        break;
      let last = Math.max(lineStart, consumed);
      // Preserve clause context: commas/colons are model prosody, not requests.
      const boundary = /[.!?]["'”’)]*(?=\s|$)|\n/g;
      for (const match of raw.matchAll(boundary)) {
        const position = rawStart + (match.index ?? 0) + match[0].length;
        const fragment = text.slice(last, position);
        if (
          (fragment.match(/\[/g)?.length ?? 0) !== (fragment.match(/\]/g)?.length ?? 0) ||
          (fragment.match(/\(/g)?.length ?? 0) !== (fragment.match(/\)/g)?.length ?? 0)
        )
          continue;
        if (!complete && !ended && position === text.length) continue;
        emit(position);
        last = position;
      }
      if (!final && end - consumed > 2000) {
        const space = text.lastIndexOf(" ", consumed + 2000);
        const fragment = text.slice(consumed, space);
        if (
          space > consumed &&
          !["[", "]", "(", ")", "<"].some((marker) => fragment.includes(marker))
        )
          emit(space);
      }
      if (ended) emit(end);
    }
    lineStart = end;
  }
  return { phrases, consumedCharacters: final && consumed === text.length ? rawLength : consumed };
}
