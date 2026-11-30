import { messageReplyAttachmentName } from "../../contracts/conversations/task-input";
import { markdownSummary } from "./message-summary";
import { textPreview } from "./text-preview";

const replyHeader = "> replying to message: ";

export function messageReplyQuote(entryId: string, text: string) {
  return `${replyHeader}${entryId}\n\n${text}`;
}

/** Decode the existing quote envelope without changing the text attached for the agent. */
export function messageReplyContext(name: string, text: string) {
  if (name !== messageReplyAttachmentName || !text.startsWith(replyHeader)) return undefined;
  const headerEnd = text.indexOf("\n\n", replyHeader.length);
  if (headerEnd < 0) return undefined;
  const entryId = text.slice(replyHeader.length, headerEnd);
  if (!/^\S{1,256}$/.test(entryId)) return undefined;

  // Inline images aren't a text excerpt. Use the same Markdown summary as other
  // conversation previews and give the renderer a bounded, single-line label.
  const body = text.slice(headerEnd + 2, headerEnd + 8_000);
  const summary = markdownSummary(body.replace(/!\[[^\]]*\]\([^)]*\)/g, ""));
  const preview =
    summary && /[\p{L}\p{N}\p{S}]/u.test(summary) ? textPreview(summary, 120) : undefined;
  return { entryId, preview };
}

export function messageReplyLabel(preview?: string) {
  return preview ?? "Original message";
}
