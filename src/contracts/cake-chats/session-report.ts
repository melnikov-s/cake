import { Schema } from "effect";
import { MessageReference } from "../conversations/message-reference";

/** The report behind a line of the session digest, for the memory of a permanent chat. */
export const SessionReport = Schema.Struct({
  /** The message ID that the report has when it arrives as a turn of its own. */
  id: Schema.String,
  sessionId: Schema.String,
  title: Schema.String,
  text: Schema.String,
  missing: Schema.optionalKey(Schema.Literals(["withheld", "summary"])),
  ref: Schema.optionalKey(MessageReference),
});
export interface SessionReport extends Schema.Schema.Type<typeof SessionReport> {}
