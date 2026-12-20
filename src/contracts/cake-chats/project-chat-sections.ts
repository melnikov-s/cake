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

/** Only rows that can start or affect a passage, with a bounded display label. */
export const PassageFact = Schema.Struct({
  anchor: Schema.String,
  title: Schema.String,
  kind: Schema.Literals(["human", "reply", "marker", "incoming", "activity"]),
  inputId: Schema.optionalKey(Schema.String),
  todoId: Schema.optionalKey(Schema.String),
  pending: Schema.optionalKey(Schema.Literal(true)),
  newTopic: Schema.optionalKey(Schema.Literal(true)),
  source: Schema.optionalKey(TodoResultOrigin),
});
export interface PassageFact extends Schema.Schema.Type<typeof PassageFact> {}

export const IndexedPassageFact = Schema.Struct({
  ...PassageFact.fields,
  cursor: Schema.String,
});
export interface IndexedPassageFact extends Schema.Schema.Type<typeof IndexedPassageFact> {}

export const ProjectChatSectionIndex = Schema.Struct({
  // Absent while another bounded migration step is needed.
  facts: Schema.optionalKey(Schema.Array(IndexedPassageFact)),
});
export interface ProjectChatSectionIndex extends Schema.Schema.Type<
  typeof ProjectChatSectionIndex
> {}
