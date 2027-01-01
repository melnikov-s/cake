import { Schema } from "effect";

/** What the meter of a permanent chat needs besides the usage of its current session. */
export const ChatContextStatus = Schema.Struct({
  /** The Active context limit, or less if the model holds less. A running reply can pass it. */
  limitTokens: Schema.Int.check(Schema.isGreaterThan(0)),
  /** Absent before the first message, which starts a session. */
  current: Schema.optionalKey(
    Schema.Struct({
      /** The user chose another model, so the next message starts a new session. */
      changesModel: Schema.Boolean,
      /** The user closed a skill or temporary instruction that is still in the context. */
      closedInstructions: Schema.optionalKey(Schema.Literal(true)),
      /** Only if the session has the voice instructions and the next message doesn't need them, or the reverse. */
      voice: Schema.optionalKey(Schema.Struct({ current: Schema.Boolean, wanted: Schema.Boolean })),
    }),
  ),
});
export interface ChatContextStatus extends Schema.Schema.Type<typeof ChatContextStatus> {}
