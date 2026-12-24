import { Schema } from "effect";
import { uiPartSchema } from "../conversations/session-contract";

export const SharedTodoPosition = Schema.Struct({
  timestamp: Schema.Finite,
  sessionId: Schema.String,
  entryId: Schema.Int.check(Schema.isGreaterThan(0)),
});
export interface SharedTodoPosition extends Schema.Schema.Type<typeof SharedTodoPosition> {}

export const SharedTodoRange = Schema.Struct({
  position: SharedTodoPosition,
  parts: Schema.Array(uiPartSchema),
});
export interface SharedTodoRange extends Schema.Schema.Type<typeof SharedTodoRange> {}

/** Consecutive messages of one chat. */
export const SharedTodoMessages = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  parts: Schema.Array(uiPartSchema),
});

export const SharedTodoPage = Schema.Struct({
  ranges: Schema.Array(SharedTodoMessages),
  before: Schema.NullOr(Schema.String),
  linkedRefs: Schema.Array(Schema.String),
});
export interface SharedTodoPage extends Schema.Schema.Type<typeof SharedTodoPage> {}

export function compareSharedTodoPosition(a: SharedTodoPosition, b: SharedTodoPosition) {
  return (
    a.timestamp - b.timestamp || a.sessionId.localeCompare(b.sessionId) || a.entryId - b.entryId
  );
}
