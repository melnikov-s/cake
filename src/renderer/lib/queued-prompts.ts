import { shortId } from "../../contracts/project-sessions/session-reference";
import { labelComposerReferences } from "../../contracts/conversations/composer-references";
import { messageComments } from "../../contracts/conversations/original-input";
import type { Attachment, UiPart } from "../../contracts/conversations/session-contract";
import { describeCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { widgetMessageWords } from "./widget-message-markdown";
import { readAnswerTags } from "../../utils/message-answers";
import type { QueuedPrompt } from "../stores/ChatStore";

type QueuedText = Pick<QueuedPrompt, "text" | "source" | "provenance" | "widgetMessage">;

/** Only an agent's message can offer answers; the user's own words stay as written. */
export const queuedMessageText = ({ text, source, provenance }: QueuedText) =>
  source || provenance === "agent" ? readAnswerTags(text).text : text;

/** A worker's queued result reads as its titled outcome, not Cake's `Session <uuid>` lead line. */
function queuedPromptText(entry: QueuedText): string {
  if (entry.widgetMessage) return widgetMessageWords(entry.text);
  if (!entry.source) return queuedMessageText(entry);
  const described = describeCrossSessionMessage(entry.text, entry.source);
  if (!described.outcome) return queuedMessageText(entry);
  const { sender } = entry.source;
  const title =
    sender.title === `Session ${sender.sessionId}`
      ? `Session ${shortId(sender.sessionId)}`
      : sender.title;
  const body = readAnswerTags(described.body).text.replace(/\s+/g, " ").trim();
  return `${title} — ${described.outcome}${body ? `: ${body}` : ""}`;
}

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const attachmentName = (attachment: Attachment) =>
  attachment.kind === "annotation"
    ? counted(attachment.annotations.length, "annotation")
    : attachment.name;

export interface QueuedPromptTitle {
  text: string;
  /** How many comments or attachments the text leaves out. Apart, so that a cut-off text keeps it. */
  more?: string;
  /** Both as one line. */
  label: string;
  /** What the title doesn't already say. */
  attachments: readonly Attachment[];
}

/** What a waiting message is called: its text, else the user's comments, else what is attached.
 * A clicked answer is a comment on the agent's question, so it is called by its label. */
export function queuedPromptTitle(
  entry: QueuedText & Pick<QueuedPrompt, "attachments">,
): QueuedPromptTitle {
  const titled = (text: string, count: number, attachments: readonly Attachment[]) => {
    const more = count > 1 ? `+${count - 1} more` : undefined;
    return { text, more, label: more ? `${text} ${more}` : text, attachments };
  };
  const { attachments } = entry;
  const text = labelComposerReferences(queuedPromptText(entry));
  if (text.trim()) return titled(text, 1, attachments);
  const comments = messageComments(attachments);
  if (comments[0])
    return titled(
      labelComposerReferences(comments[0].comment.trim()),
      comments.length,
      attachments.filter((item) => item.kind !== "annotation" || !messageComments([item]).length),
    );
  const name = attachments.map(attachmentName).find((name) => name.trim());
  return name
    ? titled(name, attachments.length, attachments)
    : titled(counted(attachments.length, "attachment"), 1, attachments);
}

/** The passages that a message is about, each with the user's comment. */
export const queuedQuotes = (attachments: readonly Attachment[]) =>
  attachments.flatMap((item): { selectedText: string; comment?: string }[] => {
    if (item.kind === "annotation") return [...item.annotations];
    return item.kind === "source" && item.comment?.trim()
      ? [{ selectedText: item.selectedText ?? item.name, comment: item.comment }]
      : [];
  });

type TextPart = Extract<UiPart, { kind: "text" }>;

/** Older messages don't say who scheduled them. Those of this chat stay with the user, who may have
 * written them. Only an agent schedules from another chat. */
const isScheduledByAgent = (
  { scheduledBy, createdBySessionId }: NonNullable<TextPart["scheduled"]>,
  sessionId: string,
) =>
  scheduledBy === undefined
    ? createdBySessionId !== undefined && createdBySessionId !== sessionId
    : scheduledBy === "agent";

function provenanceOf(part: TextPart, sessionId: string): QueuedPrompt["provenance"] {
  const internal = part.queuedInput?.internal;
  if (
    part.crossSession ||
    part.subagentReport ||
    part.agentSource ||
    internal === "SubagentCompletion" ||
    internal === "AgentUpdate" ||
    (part.scheduled && isScheduledByAgent(part.scheduled, sessionId))
  )
    return "agent";
  if (internal === "AttentionItem") return "attention";
  return internal ? "automatic" : undefined;
}

/** One projection and editability policy for the inputs that chat `sessionId` has accepted. */
export function queuedPrompts(parts: readonly UiPart[], sessionId: string): QueuedPrompt[] {
  return parts.flatMap((part) => {
    if (
      part.kind !== "text" ||
      part.role !== "user" ||
      (part.deliveryState !== "queued" && part.deliveryState !== "steering")
    )
      return [];
    const provenance = provenanceOf(part, sessionId);
    return [
      {
        id: part.id,
        text: part.text,
        itemId: part.queuedInput?.itemId,
        turnId: part.queuedInput?.turnId,
        command: part.queuedInput?.command,
        attachments: part.queuedInput?.attachments.slice() ?? [],
        original: part.queuedInput?.original,
        widgetMessage: part.queuedInput?.widgetMessage,
        renderUserMessageAsMarkdown:
          part.queuedInput?.renderUserMessageAsMarkdown ?? part.renderAs === "markdown",
        state: part.deliveryState,
        source: part.crossSession,
        provenance,
        // The user clicked a recommendation, although Cake wrote its text.
        incoming:
          provenance === "agent" ||
          (provenance === "automatic" &&
            part.queuedInput?.internal !== "RecommendedTodo" &&
            part.queuedInput?.internal !== "ResumeDiscussion"),
        scheduled: part.scheduled,
        automatic: Boolean(part.queuedInput?.internal || part.subagentReport),
        editable:
          Boolean(part.queuedInput) &&
          !part.queuedInput?.command &&
          !part.queuedInput?.internal &&
          !part.queuedInput?.widgetMessage &&
          !part.subagentReport &&
          !part.crossSession &&
          !part.scheduled,
      },
    ];
  });
}
