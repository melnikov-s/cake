import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Message } from "@earendil-works/pi-durable-ai";
import {
  withoutPassiveNotices,
  type InternalInput,
} from "../../../contracts/conversations/internal-input";
import { isTopicHumanInput } from "./internal-input-projection";
import { splitContextReminders } from "./session-context-reminders";
import { transcriptSourceText } from "./transcript-source-text";
import { textFromContent } from "./tool-projection";
import { parseContextAttachmentBlocks } from "./user-message-transport";

type Original = Message | Extract<SessionEntry, { type: "message" }>["message"];

/** The topic corpus is deliberately narrower than transcript/archive read: only plain
 * human dialogue and finished assistant prose, never transport, tool traffic or reasoning. */
export function topicDialogue(message: Original, internal?: InternalInput) {
  if (message.role === "user") {
    if (
      typeof message.content !== "string" &&
      message.content.some((part) => part.type === "image")
    )
      return;
    const transport = splitContextReminders(
      withoutPassiveNotices(textFromContent(message.content), internal),
      internal,
    ).text;
    const text =
      (internal?._tag === "UserWithReminders" ? internal.userText : undefined) ?? transport;
    if (!isTopicHumanInput(text, internal) || !isTopicHumanInput(transport, internal)) return;
    const parsed = parseContextAttachmentBlocks(text);
    if (parseContextAttachmentBlocks(transport).attachments.length || parsed.attachments.length)
      return;
    return parsed.text || undefined;
  }
  if (
    message.role !== "assistant" ||
    message.stopReason !== "stop" ||
    message.content.some((block) => block.type === "toolCall")
  )
    return;
  const text = transcriptSourceText(message);
  return text.trim() ? text : undefined;
}
