import { Schema } from "effect";

/** What a window says before it closes or Cake quits. */
export const WindowCloseAnswer = Schema.Struct({
  /** Its state could not be saved. */
  error: Schema.optionalKey(Schema.String),
  /** The widgets with a recording that is neither sent nor discarded. It ends with the window. */
  recordings: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface WindowCloseAnswer extends Schema.Schema.Type<typeof WindowCloseAnswer> {}
