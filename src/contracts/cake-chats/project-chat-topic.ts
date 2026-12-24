import { Schema } from "effect";

/** The topic a message of a permanent chat is filed in. */
export const MessageTopic = Schema.Struct({
  id: Schema.String,
  title: Schema.optionalKey(Schema.String),
});
export interface MessageTopic extends Schema.Schema.Type<typeof MessageTopic> {}
