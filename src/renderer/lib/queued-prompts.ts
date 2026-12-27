import { shortId } from "../../contracts/project-sessions/session-reference";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { describeCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import type { QueuedPrompt } from "../stores/ChatStore";

/** A worker's queued result reads as its titled outcome, not Cake's `Session <uuid>` lead line. */
export function queuedPromptText(entry: Pick<QueuedPrompt, "text" | "source">): string {
  if (!entry.source) return entry.text;
  const described = describeCrossSessionMessage(entry.text, entry.source);
  if (!described.outcome) return entry.text;
  const { sender } = entry.source;
  const title =
    sender.title === `Session ${sender.sessionId}`
      ? `Session ${shortId(sender.sessionId)}`
      : sender.title;
  const body = described.body.replace(/\s+/g, " ").trim();
  return `${title} — ${described.outcome}${body ? `: ${body}` : ""}`;
}

type TextPart = Extract<UiPart, { kind: "text" }>;

function provenanceOf(part: TextPart, sessionId: string): QueuedPrompt["provenance"] {
  const internal = part.queuedInput?.internal;
  // The user's own schedules name their chat, and so do those its agent made there.
  const scheduledBy = part.scheduled?.createdBySessionId;
  if (
    part.crossSession ||
    part.subagentReport ||
    part.agentSource ||
    internal === "SubagentCompletion" ||
    internal === "AgentUpdate" ||
    (scheduledBy !== undefined && scheduledBy !== sessionId)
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
        renderUserMessageAsMarkdown:
          part.queuedInput?.renderUserMessageAsMarkdown ?? part.renderAs === "markdown",
        state: part.deliveryState,
        source: part.crossSession,
        provenance,
        // The user clicked a recommendation, although Cake wrote its text.
        incoming:
          provenance === "agent" ||
          (provenance === "automatic" && part.queuedInput?.internal !== "RecommendedTodo"),
        scheduled: part.scheduled,
        automatic: Boolean(part.queuedInput?.internal || part.subagentReport),
        editable:
          Boolean(part.queuedInput) &&
          !part.queuedInput?.command &&
          !part.queuedInput?.internal &&
          !part.subagentReport &&
          !part.crossSession &&
          !part.scheduled,
      },
    ];
  });
}
