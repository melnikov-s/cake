import { sessionNotificationEntries } from "../../contracts/cake-chats/session-digest-reminder";
import { labelComposerReferences } from "../../contracts/conversations/composer-references";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { shortId } from "../../contracts/project-sessions/session-reference";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import { isRoutineUpdate, type BackgroundWork } from "../../utils/agent-activity";
import { markdownSummary } from "./message-summary";
import { meaningfulSessionTitle } from "./session-source-label";
import { textPreview } from "./text-preview";

/** What the sessions and subagents behind a message work on. */
function subjects(part: UiPart, chatId: string): readonly string[] {
  if (part.kind === "context" || part.kind === "text") {
    if (part.subagentReport) return [subagentTaskTitle(part.subagentReport.task)];
  }
  if (part.kind === "context")
    return sessionNotificationEntries(part.text)
      .filter((update) => isRoutineUpdate(update, chatId))
      .map(({ title }) => title);
  if (part.kind !== "text") return [];
  if (part.agentSource) return [part.agentSource.title];
  if (!part.crossSession) return [];
  const { title, sessionId } = part.crossSession.sender;
  return [meaningfulSessionTitle(title, sessionId) ?? `Session ${shortId(sessionId)}`];
}

/** One line on what background work is about: its newest subject, and how many others it has. */
export function backgroundWorkSubject({ parts }: BackgroundWork, chatId: string) {
  const all = new Set(parts.toReversed().flatMap((part) => subjects(part, chatId)));
  const [newest] = all;
  if (newest === undefined) {
    // Saved replies and pages that start in the middle of a turn have no message to name it.
    const reply = parts.findLast(
      (part) => part.kind === "text" && part.role === "assistant" && part.text.trim(),
    );
    if (reply?.kind === "text") return markdownSummary(reply.text);
    const context = parts.findLast((part) => part.kind === "context");
    return context?.kind === "context" ? context.title : undefined;
  }
  const title = textPreview(labelComposerReferences(newest));
  return all.size > 1 ? `${title} and ${all.size - 1} more` : title;
}
