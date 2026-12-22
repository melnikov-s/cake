import { Schema } from "effect";

export class DurableChatError extends Schema.TaggedError<DurableChatError>()("DurableChatError", {
  operation: Schema.String,
  message: Schema.String,
}) {}
