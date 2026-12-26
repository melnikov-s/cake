import { Schema } from "effect";
import { CrossSessionMessageMetadata } from "./cross-session-message";

const queuedText = Schema.String.check(Schema.isMaxLength(262_144));

/** Transient queue state owned by a live Pi conversation runtime. */
export const PiQueuedMessages = Schema.Struct({
  steering: Schema.Array(queuedText),
  followUp: Schema.Array(queuedText),
});
export interface PiQueuedMessages extends Schema.Schema.Type<typeof PiQueuedMessages> {}

const PiPendingMessage = Schema.Struct({
  itemId: Schema.String.check(Schema.isUUID(4)),
  partId: Schema.optionalKey(Schema.String),
  /** Stable input identity, when a scheduled queue item is being recovered. */
  turnId: Schema.optionalKey(Schema.String),
  lane: Schema.Literals(["steering", "follow-up"]),
  position: Schema.Int.check(Schema.isGreaterThan(0)),
  state: Schema.Literals(["queued", "compaction-held", "command-queued"]),
  text: queuedText,
  crossSession: Schema.optionalKey(CrossSessionMessageMetadata),
  /** The agent that may have read it already, if nobody can tell. */
  readUnknownBy: Schema.optionalKey(Schema.String),
});
/** Structured, process-lifetime view of Pi's live queue. */
export const PiPendingMessages = Schema.Struct({ items: Schema.Array(PiPendingMessage) });
export interface PiPendingMessages extends Schema.Schema.Type<typeof PiPendingMessages> {}

export const PiPendingMessageReorder = Schema.Struct({
  itemId: PiPendingMessage.fields.itemId,
  position: PiPendingMessage.fields.position,
});
export interface PiPendingMessageReorder extends Schema.Schema.Type<
  typeof PiPendingMessageReorder
> {}
