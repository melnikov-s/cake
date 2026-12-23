import { transcriptTitle } from "./transcript-title";

/** A message whose reply has not yet said what it belongs to. */
export const PENDING_TOPIC_TITLE = "New message";
/** A real topic that nothing has named yet. */
export const UNTITLED_TOPIC_TITLE = "Untitled topic";
/** A to-do section whose to-do is not loaded. Its live title replaces this. */
export const UNKNOWN_TODO_TITLE = "To-do";
const UNTITLED_HISTORY_PREFIX = "Untitled · ";

const letters = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A usable heading, or undefined when it is blank or just the message's opening words.
 * A few words can be both a whole message and a fair title, so short ones are accepted. */
export function summarizedTopicTitle(value: string | undefined, message: string) {
  const title = transcriptTitle(value ?? "");
  if (!title || title === UNTITLED_TOPIC_TITLE) return;
  const plain = letters(title);
  const long = plain.length > 24 || title.split(" ").length > 4;
  return long && letters(message.slice(0, 1_000)).startsWith(plain) ? undefined : title;
}

/** Older headings could be saved from the message itself. They are not summaries. */
export const quotesMessage = (title: string, message: string) =>
  title !== UNTITLED_TOPIC_TITLE && summarizedTopicTitle(title, message) === undefined;

/** When a turn happened, from the identity Pi's timestamp gives its row. */
export function turnTime(part: { readonly renderKey?: string; readonly requestedAt?: number }) {
  const sent = part.renderKey?.match(/^user-(\d+)$/)?.[1];
  return sent === undefined ? part.requestedAt : Number(sent);
}

/** Text Cake shows in place of a title. It must never become a to-do's name. */
export const isTopicPlaceholder = (title: string) =>
  title === UNTITLED_TOPIC_TITLE ||
  title === PENDING_TOPIC_TITLE ||
  title.startsWith(UNTITLED_HISTORY_PREFIX);

/** History that was never titled. The date tells stops apart without quoting the message. */
export function untitledHistoryTitle(at: number | undefined) {
  if (at === undefined || !Number.isFinite(at)) return UNTITLED_TOPIC_TITLE;
  return `${UNTITLED_HISTORY_PREFIX}${new Date(at).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}
