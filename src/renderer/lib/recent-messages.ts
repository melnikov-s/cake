import type { UiPart } from "../../contracts/conversations/session-contract";
import type { MessageCleanupInput } from "../../contracts/conversations/message-cleanup";

const maximumMessages = 8;
const maximumCharacters = 600;

/** The end of the conversation, short enough that cleaning up a message stays fast. */
export function recentMessages(parts: readonly UiPart[]): MessageCleanupInput["recentMessages"] {
  const recent: MessageCleanupInput["recentMessages"][number][] = [];
  for (let index = parts.length - 1; index >= 0 && recent.length < maximumMessages; index -= 1) {
    const part = parts[index];
    if (part?.kind !== "text" || !part.text.trim()) continue;
    const agent = part.crossSession ?? part.agentSource ?? part.subagentReport ?? part.scheduled;
    recent.unshift({
      from: part.role === "assistant" ? "assistant" : agent ? "other agent" : "user",
      text: part.text.slice(0, maximumCharacters),
    });
  }
  return recent;
}
