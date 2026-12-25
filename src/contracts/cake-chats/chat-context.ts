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

/** Guidance by name: what the user wrote for the chat, and what follows from its settings. */
export type ChatGuidance = Readonly<Record<string, string>>;

/**
 * What changed since the session was told. Its system prompt stays as it is, because other text
 * would lose the prompt cache.
 */
export function changedGuidance(told: ChatGuidance, now: ChatGuidance) {
  const changed = Object.entries(now).filter(([name, text]) => text !== (told[name] ?? ""));
  if (!changed.length) return undefined;
  return [
    "<cake-instructions>",
    "These instructions changed after this session started. Each replaces the whole earlier version of the same part.",
    ...changed.map(
      ([name, text]) => `# ${name}\n\n${text || "Removed. The earlier version no longer applies."}`,
    ),
    "</cake-instructions>",
  ].join("\n\n");
}
