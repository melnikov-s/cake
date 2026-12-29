import { Schema } from "effect";
import { uiPartSchema } from "../conversations/session-contract";

/** Consecutive messages of one chat. */
const SharedTodoMessages = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  sourceTitle: Schema.optionalKey(Schema.String),
  parts: Schema.Array(uiPartSchema),
});

export const SharedTodoPage = Schema.Struct({
  ranges: Schema.Array(SharedTodoMessages),
  before: Schema.NullOr(Schema.String),
  linkedRefs: Schema.Array(Schema.String),
});
export interface SharedTodoPage extends Schema.Schema.Type<typeof SharedTodoPage> {}

/** Which to-dos have a conversation to open. Never says how much was said. */
export const DiscussedTodosUpdate = Schema.TaggedUnion({
  Snapshot: { ids: Schema.Array(Schema.String) },
  Changed: { added: Schema.Array(Schema.String), removed: Schema.Array(Schema.String) },
});
export type DiscussedTodosUpdate = typeof DiscussedTodosUpdate.Type;
