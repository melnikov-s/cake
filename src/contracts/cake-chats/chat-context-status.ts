import { Schema } from "effect";

/** What the meter of a permanent chat needs besides the usage of its current session. */
export const ChatContextStatus = Schema.Struct({
  /** The Active context limit, or less if the model holds less. */
  limitTokens: Schema.Int.check(Schema.isGreaterThan(0)),
  /** Absent before the first message, which starts a session. */
  current: Schema.optionalKey(
    Schema.Struct({
      /** The user chose another model, so the next message starts a new session. */
      changesModel: Schema.Boolean,
    }),
  ),
});
export interface ChatContextStatus extends Schema.Schema.Type<typeof ChatContextStatus> {}
