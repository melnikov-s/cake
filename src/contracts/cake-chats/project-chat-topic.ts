import { Schema } from "effect";

export const ChatTopicId = Schema.String.check(Schema.isPattern(/^topic-[a-z0-9]{1,32}$/));
export const ChatSubjectId = Schema.Union([Schema.String.check(Schema.isUUID(4)), ChatTopicId]);
export const isChatTopicId = Schema.is(ChatTopicId);

/** The topic a message of a permanent chat is filed in. */
export const MessageTopic = Schema.Struct({
  id: Schema.String,
  title: Schema.optionalKey(Schema.String),
});
export interface MessageTopic extends Schema.Schema.Type<typeof MessageTopic> {}
