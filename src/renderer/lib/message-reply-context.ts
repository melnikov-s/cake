import {
  messageReplyAttachmentName,
  readMessageReply,
} from "../../contracts/conversations/task-input";
import { markdownSummary } from "./message-summary";
import { textPreview } from "./text-preview";

/** Decode the existing quote envelope without changing the text attached for the agent. */
export function messageReplyContext(name: string, text: string) {
  const reply = name === messageReplyAttachmentName ? readMessageReply(text) : undefined;
  if (!reply) return undefined;

  // Inline images aren't a text excerpt. Use the same Markdown summary as other
  // conversation previews and give the renderer a bounded, single-line label.
  const body = reply.text.slice(0, 8_000);
  const summary = markdownSummary(body.replace(/!\[[^\]]*\]\([^)]*\)/g, ""));
  const preview =
    summary && /[\p{L}\p{N}\p{S}]/u.test(summary) ? textPreview(summary, 120) : undefined;
  return { entryId: reply.entryId, preview };
}

export function messageReplyLabel(preview?: string) {
  return preview ?? "Original message";
}
