import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import { watchedSessions } from "./sessionFacts";

type Watching = Pick<ScheduledMessage, "targetSessionId" | "text" | "trigger">;

/**
 * Whether a repeating message would keep chats waking each other: the end of a chat sends it, and
 * the message leads to the end of that chat again.
 */
export function wakesItself(message: Watching, others: readonly Watching[]) {
  const { trigger, text } = message;
  // Sent once, it ends any such round.
  if (!trigger?.repeat || text === undefined) return false;
  const wakes = [message, ...others].filter(
    ({ text, trigger }) => text !== undefined && trigger?.repeat,
  );
  const reached = new Set([message.targetSessionId]);
  for (const id of reached)
    for (const { targetSessionId, trigger } of wakes)
      if (trigger && watchedSessions(trigger.condition).some(({ sessionId }) => sessionId === id))
        reached.add(targetSessionId);
  return watchedSessions(trigger.condition).some(({ sessionId }) => reached.has(sessionId));
}
