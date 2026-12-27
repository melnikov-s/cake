import { Schema } from "effect";
import { ChatSubjectId, isChatTopicId, type ChatSubjectTarget } from "../cake-chats/chat-memory";

/** Only the link is durable here. Dialogue belongs to chat memory. */
export const SessionSubject = Schema.Struct({
  chatId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  subjectId: ChatSubjectId,
  mode: Schema.Literals(["focus", "continue"]),
});
export interface SessionSubject extends Schema.Schema.Type<typeof SessionSubject> {}

/** Shared by live and replay filing. A continuation has one original subject,
 * not another automatically generated topic or an additional copy of the turn. */
export const linkedSubjectTarget = (
  state: {
    readonly sessionPurposes?: readonly {
      readonly sessionId: string;
      readonly subject?: SessionSubject;
    }[];
  },
  sessionId: string,
  chatId: string,
): Exclude<ChatSubjectTarget, { _tag: "NewTopic" }> | undefined => {
  const link = state.sessionPurposes?.find((item) => item.sessionId === sessionId)?.subject;
  if (!link || link.chatId !== chatId) return;
  return isChatTopicId(link.subjectId)
    ? { _tag: "Topic", id: link.subjectId }
    : { _tag: "Todo", id: link.subjectId, chatId };
};
