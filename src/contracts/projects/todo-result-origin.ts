import { Schema } from "effect";

/** Source identity, not the body of an incoming message. */
const TodoResultOrigin = Schema.Struct({
  sessionIds: Schema.optionalKey(Schema.Array(Schema.String)),
  subagent: Schema.optionalKey(
    Schema.Struct({ parentSessionId: Schema.String, handleId: Schema.String }),
  ),
  message: Schema.optionalKey(Schema.Struct({ sessionId: Schema.String, entryId: Schema.String })),
  references: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface TodoResultOrigin extends Schema.Schema.Type<typeof TodoResultOrigin> {}
