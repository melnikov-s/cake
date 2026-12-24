/**
 * What Cake adds to a permanent chat's message for the model only: the subject note, notes from
 * outside the conversation and, after a compaction in the middle of a reply, the work so far.
 */
const open = "<cake-chat-context>\n";
const close = "\n</cake-chat-context>\n\n";

/** Tool output and titles are data. They must not end the block they are quoted in. */
const contained = (text: string) => text.replaceAll("</cake-chat-context", "<\\/cake-chat-context");

export const withChatContext = (text: string, notes: readonly string[]) =>
  notes.length ? `${open}${contained(notes.join("\n\n"))}${close}${text}` : text;

/** Removes the block only where Cake puts it, never a tag that the user wrote. */
export function stripChatContext(text: string) {
  if (!text.startsWith(open)) return text;
  const end = text.indexOf(close);
  return end < 0 ? text : text.slice(end + close.length);
}
