import { Schema } from "effect";
import { CompletionFailureCategory } from "../pi/model-data";

/** Only structured, safe failure information crosses into the chat projection. */
export const CakeChatMemoryBlocker = Schema.Struct({
  reason: CompletionFailureCategory,
  model: Schema.optionalKey(Schema.String),
  id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  n: Schema.Int.check(Schema.isGreaterThan(0)),
});
export interface CakeChatMemoryBlocker extends Schema.Schema.Type<typeof CakeChatMemoryBlocker> {}

export const cakeChatMemoryBlockedMessage =
  "Chat is paused. Retry memory summarization before sending another message.";
