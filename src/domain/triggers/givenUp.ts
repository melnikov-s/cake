import { Effect } from "effect";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { describeCondition } from "../../utils/trigger-text";
import { inheritTaskInputProtection } from "../conversations/taskInputs";

const longest = 300;
const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, " ");
  return line.length > longest ? `${line.slice(0, longest)}…` : line;
};

const moment = (iso: string) =>
  new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/**
 * Tells a chat that a message meant for it was given up. The notice wakes nobody: the agent reads
 * it with the next user message. Its ID is the message's, so doing this again adds nothing.
 */
export const tellGivenUp = Effect.fn("Triggers.tellGivenUp")(function* (
  { id, targetSessionId, createdBySessionId, text, model, trigger }: ScheduledMessage,
  now: number,
) {
  if (!trigger?.until || trigger.fired) return;
  const waits = describeCondition(trigger.condition);
  const what =
    text === undefined
      ? `This chat was to switch to ${model?.modelId ?? "another model"} ${waits}.`
      : `“${excerpt(text)}” was to be sent ${waits}.`;
  const notice = {
    title: text === undefined ? "Model not switched" : "Message not sent",
    detail: `${what} Cake did not see that happen by ${moment(trigger.until)}, so it stopped waiting.`,
  };
  const key = `given-up:${id}`;
  // A permanent chat keeps its notes in place for good. Other chats have no notes.
  if (isCakeChatSessionId(targetSessionId))
    return yield* (yield* ChatMemoryStorage).addNote({
      ...notice,
      key,
      chatId: targetSessionId,
      createdAt: now,
      text: `${notice.title}. ${notice.detail}`,
    });
  // The notice quotes the message.
  if (text !== undefined && createdBySessionId !== undefined)
    yield* inheritTaskInputProtection(createdBySessionId, targetSessionId);
  yield* (yield* SessionFamilyStorage).deferPassiveNotice({
    id: key,
    recipientSessionId: targetSessionId,
    title: notice.title,
    text: notice.detail,
  });
});
