import { Schema } from "effect";
import { MessageReference } from "./message-reference";

const id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
/** Integrations choose the IDs of their rows. */
const itemId = Schema.NonEmptyString.check(Schema.isMaxLength(1_024));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What a saved conversation has besides its messages, if its integration keeps it. */
export const SessionActivityKind = Schema.Literals(["tools", "reasoning"]);
export type SessionActivityKind = typeof SessionActivityKind.Type;

export const SessionRead = Schema.Struct({
  sessionId: Schema.optionalKey(id),
  ref: Schema.optionalKey(
    MessageReference.annotate({
      description: "A message of the session. The page starts at the user message of its turn",
    }),
  ),
  include: Schema.optionalKey(
    Schema.Array(Schema.Literals(["messages", ...SessionActivityKind.literals]))
      .check(Schema.isMinLength(1), Schema.isUnique())
      .annotate({ description: 'Defaults to ["messages"]' }),
  ),
  last: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)).annotate({
      description: "Items per page, 30 by default",
    }),
  ),
  before: Schema.optionalKey(itemId.annotate({ description: "Items before this item ID" })),
  after: Schema.optionalKey(itemId.annotate({ description: "Items after this item ID" })),
  itemId: Schema.optionalKey(itemId.annotate({ description: "Read only this item, in full" })),
  offset: Schema.optionalKey(count),
}).check(
  Schema.makeFilter(({ sessionId, ref, before, after, itemId, offset }) => {
    if ((sessionId === undefined) === (ref === undefined))
      return "Pass exactly one of sessionId, ref";
    if (before !== undefined && after !== undefined) return "Pass before or after, not both";
    if (offset !== undefined && itemId === undefined) return "offset needs itemId";
    return true;
  }),
);
export interface SessionRead extends Schema.Schema.Type<typeof SessionRead> {}

export const SessionReadItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["user", "assistant", "note", "reasoning", "tool"]),
  tool: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
  text: Schema.String,
  /** Length of the whole item, if `text` is only a part of it. */
  totalChars: Schema.optionalKey(count),
});
export interface SessionReadItem extends Schema.Schema.Type<typeof SessionReadItem> {}

export const SessionHandoffs = Schema.Struct({ sessionId: id });
export const SessionHandoffChain = Schema.Struct({
  currentSessionId: id,
  sessionIds: Schema.Array(id),
});
export interface SessionHandoffChain extends Schema.Schema.Type<typeof SessionHandoffChain> {}

export const SessionReadResult = Schema.Struct({
  currentSessionId: Schema.optionalKey(SessionHandoffChain.fields.currentSessionId),
  sessionIds: Schema.optionalKey(SessionHandoffChain.fields.sessionIds),
  sessionId: Schema.String,
  integration: Schema.String,
  /** `saved-dialogue`: the session is gone, and this is what Cake saved of a permanent chat. */
  from: Schema.Literals(["session", "saved-dialogue"]),
  note: Schema.optionalKey(Schema.String),
  /** Asked for, but not something that this source has. */
  unavailable: Schema.optionalKey(Schema.Array(SessionActivityKind)),
  items: Schema.Array(SessionReadItem),
  before: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.String),
  /** Only when reading one item. */
  nextOffset: Schema.optionalKey(count),
});
export interface SessionReadResult extends Schema.Schema.Type<typeof SessionReadResult> {}

export interface SessionReadControl {
  handoffs(sessionId: string, signal: AbortSignal): Promise<SessionHandoffChain>;
  read(input: SessionRead, signal: AbortSignal): Promise<SessionReadResult>;
}
