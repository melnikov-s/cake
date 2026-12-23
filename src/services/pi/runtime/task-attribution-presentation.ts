import { parseTree, printParseErrorCode, type ParseError } from "jsonc-parser";
import { Option, Schema } from "effect";

const OPEN = "<cake-todo>";
const CLOSE = "</cake-todo>";

export const TOPIC_ONLY_INSTRUCTIONS =
  'For each current human <cake-turn id="…"/>, begin your first substantive reply text with <cake-todo>{"turnId":"exact cake-turn id","todoId":null}</cake-todo>. For the opening subject or a genuine subject change, include "newTopic":true and "topicTitle":"Short summary of the subject" (3-8 words, never the user\'s opening words) inside the JSON. Compare with the preceding human discussion, ignoring tools, reports and automatic inputs. Keep refinements and follow-ups in the same topic; a return after a different subject starts a new topic. Use the prefix only for marked current turns. Do not mention the metadata, add a reply just for it, or create or assign a to-do for a topic.';

const Decision = Schema.Struct({
  turnId: Schema.String.check(Schema.isUUID(4)),
  todoId: Schema.NullOr(Schema.String.check(Schema.isUUID(4))),
  newTopic: Schema.optionalKey(Schema.Boolean),
  topicTitle: Schema.optionalKey(Schema.String),
  recallTopicId: Schema.optionalKey(Schema.Unknown),
});
export interface TaskAttributionDecision extends Schema.Schema.Type<typeof Decision> {}
const decodeDecision = Schema.decodeUnknownOption(Schema.fromJsonString(Decision));

export function taskAttributionDecisions(content: readonly unknown[]) {
  const text = content.map((block) => blockText(block) ?? "").join("");
  const prefix = text.match(/^(?:\s*<cake-todo>[\s\S]*?<\/cake-todo>)*/)?.[0] ?? "";
  const decisions = new Map<string, TaskAttributionDecision[]>();
  for (const match of prefix.matchAll(/<cake-todo>([\s\S]*?)<\/cake-todo>/g)) {
    const decoded = decodeDecision(match[1]);
    if (Option.isNone(decoded)) continue;
    const list = decisions.get(decoded.value.turnId) ?? [];
    list.push(decoded.value);
    decisions.set(decoded.value.turnId, list);
  }
  return decisions;
}

/** An unfinished envelope owns only its JSON prefix, never unrelated following prose. */
function unfinishedEnd(text: string): number {
  if (!text.trimStart().startsWith("{")) return text.length - text.trimStart().length;
  const errors: ParseError[] = [];
  const node = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  const unexpected = errors.find((error) => {
    // EOF and an unterminated string are normal while receiving a JSON prefix.
    const code = printParseErrorCode(error.error);
    if (error.offset >= text.length || code === "UnexpectedEndOfString") return false;
    const tail = text.slice(error.offset).trim();
    if (code === "InvalidSymbol" && ["true", "false", "null"].some((s) => s.startsWith(tail)))
      return false;
    return true;
  });
  let end = Math.min(
    unexpected?.offset ?? text.length,
    node ? node.offset + node.length : text.length,
  );
  if (unexpected) while (end > 0 && /\s/.test(text[end - 1] ?? "")) end -= 1;
  return end;
}

/** Complete envelopes can span text slots; unfinished ones stop at non-text boundaries. */
function hiddenRanges(
  text: string,
  streaming: boolean,
  boundaries: ReadonlySet<number>,
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let code: { char: string; length: number } | undefined;
  for (let i = 0; i < text.length;) {
    if (boundaries.has(i)) code = undefined;
    const char = text[i];
    const boundary =
      char === "<" ? ([...boundaries].find((offset) => offset > i) ?? text.length) : text.length;
    if (char === "`" || char === "~") {
      let end = i + 1;
      while (text[end] === char) end += 1;
      const length = end - i;
      if (code) {
        if (
          char === code.char &&
          (length === code.length || (code.length >= 3 && length > code.length))
        )
          code = undefined;
      } else if (char === "`" || length >= 3) code = { char, length };
      i = end;
    } else if (code) i += 1;
    else if (char === "\\") i += 2;
    else if (char === '"') {
      // JSON string values and quoted examples are content, not protocol envelopes.
      i += 1;
      while (i < text.length && !boundaries.has(i)) {
        if (text[i] === "\\") i += 2;
        else if (text[i++] === '"') break;
      }
    } else if (text.startsWith(OPEN, i)) {
      const body = i + OPEN.length;
      const close = text.indexOf(CLOSE, body);
      let end: number;
      if (close !== -1) end = close + CLOSE.length;
      else {
        const bodyBoundary = [...boundaries].find((offset) => offset >= body) ?? text.length;
        end = body + unfinishedEnd(text.slice(body, bodyBoundary));
        // A JSON object may finish before the closing tag arrives, or the tag
        // may never arrive. Suppress only an actual (possibly split) close tag.
        let tag = end;
        while (/\s/.test(text[tag] ?? "") && tag < bodyBoundary) tag += 1;
        if (CLOSE.startsWith(text.slice(tag, bodyBoundary)) && tag < bodyBoundary)
          end = bodyBoundary;
      }
      ranges.push([i, end]);
      i = end;
    } else if (
      char === "<" &&
      OPEN.startsWith(text.slice(i, boundary)) &&
      (streaming || text.slice(i, boundary).startsWith("<cake-"))
    ) {
      ranges.push([i, boundary]);
      i = boundary;
    } else i += 1;
  }
  return ranges;
}

function blockText(block: unknown): string | undefined {
  if (typeof block !== "object" || block === null || Reflect.get(block, "type") !== "text")
    return undefined;
  const text = Reflect.get(block, "text");
  return typeof text === "string" ? text : undefined;
}

/** Preserve block indices/signatures and non-text blocks; never mutate originals. */
export function visibleTaskAttributionContent<T>(content: readonly T[], streaming = false): T[] {
  const boundaries = new Set<number>();
  let text = "";
  for (const block of content) {
    const value = blockText(block);
    if (value === undefined) boundaries.add(text.length);
    else text += value;
  }
  const ranges = hiddenRanges(text, streaming, boundaries);
  let offset = 0;
  return content.map((block) => {
    const original = blockText(block);
    if (original === undefined) return block;
    let visible = "";
    let cursor = offset;
    const limit = offset + original.length;
    for (const [from, to] of ranges) {
      if (to <= cursor || from >= limit) continue;
      visible += text.slice(cursor, Math.max(cursor, from));
      cursor = Math.min(limit, to);
    }
    visible += text.slice(cursor, limit);
    offset = limit;
    return typeof block === "object" && block !== null && visible !== original
      ? { ...block, text: visible }
      : block;
  });
}
