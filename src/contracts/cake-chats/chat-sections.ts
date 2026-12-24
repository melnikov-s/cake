import { Schema } from "effect";
import { MessageTopic } from "./project-chat-topic";

/** A saved message of a permanent chat, with the subject it is filed under now. */
export const ChatSectionMessage = Schema.Struct({
  /** Its ID in the source session, which its transcript row has as `entryId`. */
  id: Schema.String,
  todoId: Schema.optionalKey(Schema.String),
  topic: Schema.optionalKey(MessageTopic),
  /** Opens the history at this message. Only on one that starts a section. */
  cursor: Schema.optionalKey(Schema.String),
});
export interface ChatSectionMessage extends Schema.Schema.Type<typeof ChatSectionMessage> {}

/** Every saved message of a chat, oldest first, over all the sessions it ran on. */
export const ChatSectionIndex = Schema.Struct({ messages: Schema.Array(ChatSectionMessage) });
export interface ChatSectionIndex extends Schema.Schema.Type<typeof ChatSectionIndex> {}
