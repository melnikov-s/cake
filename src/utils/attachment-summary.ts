import type { Attachment, UiPart } from "../contracts/conversations/session-contract";
import { messageReplyAttachmentName } from "../contracts/conversations/task-input";

type Annotations = Extract<Attachment, { kind: "annotation" }>["annotations"];
type AttachedPart = Extract<UiPart, { kind: "annotation" | "attachment" }>;

const SELECTED_CHARS = 300;

function annotationLine({ selectedText, comment }: Annotations[number]) {
  const line = selectedText.replace(/\s+/g, " ").trim();
  const selected = `“${line.length > SELECTED_CHARS ? `${line.slice(0, SELECTED_CHARS)}…` : line}”`;
  return comment?.trim() ? `Comment on ${selected}: ${comment.trim()}` : `Selected ${selected}`;
}
const attachedLine = (name: string, inputId?: string) =>
  `Attached: ${name}${inputId ? ` (attachments.read reference ${inputId})` : ""}`;

const attachmentLines = (item: Attachment): readonly string[] => {
  if (item.kind === "annotation") return item.annotations.map(annotationLine);
  if (item.kind === "input") return [attachedLine(item.name, item.id)];
  return [attachedLine(item.name, "inputReference" in item ? item.inputReference?.id : undefined)];
};

/** What the user added to a message, as text for an agent: their comments in full, and the names
 * of everything else. */
export const attachmentSummary = (attachments: readonly Attachment[]) =>
  attachments.flatMap(attachmentLines).join("\n");

const [beforeReply = "", afterReply = ""] = attachedLine(messageReplyAttachmentName, "\0").split(
  "\0",
);
/** The quoted message among the attachments of a summary, and what else was attached. */
export function replyAttachment(summary = "") {
  const lines = summary.split("\n");
  const reply = lines.find((line) => line.startsWith(beforeReply) && line.endsWith(afterReply));
  return reply === undefined
    ? undefined
    : {
        reference: reply.slice(beforeReply.length, -afterReply.length),
        others: lines.filter((line) => line !== reply).join("\n"),
      };
}

/** The same for one row of a transcript. */
export const attachedPartSummary = (part: AttachedPart) =>
  part.kind === "annotation"
    ? part.annotations.map(annotationLine).join("\n")
    : attachedLine(part.name, part.inputReference?.id);
