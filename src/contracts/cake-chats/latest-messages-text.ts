import { indented, senderLine } from "./memory-result-text";
import type { MemoryMessage } from "./chat-memory-operations";

/** One message of the conversation before a compaction, for the session after it. */
export interface LatestMessage extends Pick<
  MemoryMessage,
  "id" | "role" | "at" | "text" | "attached"
> {
  /** What the user replied to. Without an ID, memory does not have it. */
  readonly quote?: { readonly id?: string; readonly text: string };
}

/** Enough to recognize a message by its start and its end. */
const QUOTE_CHARS = 600;

/**
 * Keeps the start and the end, where questions are. The mark stands at the margin, because it is
 * Cake's own. `memory-result-text.ts` separates messages from Cake's words in the same way.
 */
function shortened(text: string, maximum: number, id: string | undefined) {
  const whole = indented(text);
  if (whole.length <= maximum) return [whole];
  const rest = id ? ` memory.read ${JSON.stringify({ messageId: id })} has all of it.` : "";
  const mark = (count: number) => `[… ${count} characters left out.${rest} …]`;
  // Indentation takes space too, most of all in a text of short lines.
  const room = Math.max(0, maximum - mark(text.length).length) * (text.length / whole.length);
  const half = Math.floor(room / 2);
  // Half of an emoji is not valid text for a model.
  const start = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, "");
  const end = text.slice(text.length - half).replace(/^[\uDC00-\uDFFF]/, "");
  return [indented(start), mark(text.length - start.length - end.length), indented(end)];
}

/** The message in at most about `maximum` characters, with what it replies to or comments on. */
export function latestMessageText(message: LatestMessage, maximum = Infinity) {
  const { id, text, attached, quote } = message;
  const opening = [
    senderLine(message),
    ...(quote
      ? [
          `in reply to ${quote.id ?? "a message"}:`,
          ...shortened(quote.text, QUOTE_CHARS, quote.id),
          ...(text ? ["said:"] : []),
        ]
      : []),
  ];
  const room = maximum - opening.join("\n").length;
  // Comments stay readable after a long text.
  const added = attached
    ? ["attached:", ...shortened(attached, Math.max(room / 2, room - indented(text).length), id)]
    : [];
  return [
    ...opening,
    ...(text ? shortened(text, room - added.join("\n").length, id) : []),
    ...added,
  ].join("\n");
}
