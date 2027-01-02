import { Schema } from "effect";

const id = Schema.String.check(Schema.isMaxLength(200), Schema.isPattern(/^[\w:.-]+$/));
const milliseconds = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 90 * 24 * 60 * 60_000 }),
);
const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }));

/** Why a message was still in the page. */
export const MessageWaitReason = Schema.Literals([
  /** Its text was cleaned up, its chat was loading, or an earlier message was in this step. */
  "preparing",
  /** An earlier message of the same chat had no answer yet. */
  "earlierMessage",
  "noConnection",
  /** It was sent, and the answer did not come yet. */
  "answer",
]);
export type MessageWaitReason = Schema.Schema.Type<typeof MessageWaitReason>;

/** How a message got from a browser to Cake. It has no text, address or device in it. */
export const MessageReport = Schema.Struct({
  messageId: id,
  sessionId: id,
  operation: Schema.String.check(Schema.isMaxLength(60), Schema.isPattern(/^\w+\.\w+$/)),
  outcome: Schema.Literals(["delivered", "cancelled", "refused"]),
  /** The page saw a turn running when it was sent. The message then waits for it in Cake. */
  turnRunning: Schema.Boolean,
  /** What told the page that Cake has it, if that was not the answer to the message. */
  learnedFrom: Schema.optionalKey(Schema.Literals(["chat", "cancel"])),
  totalMs: milliseconds,
  waitedMs: Schema.Struct({
    preparing: milliseconds,
    earlierMessage: milliseconds,
    noConnection: milliseconds,
    answer: milliseconds,
  }),
  attempts: count,
  /** Attempts that ended because the connection did. */
  lostConnections: count,
  /** It was kept from an earlier page, whose waits are only in the total. */
  afterReload: Schema.Boolean,
  /** The person pressed Cancel this long after sending, and the result was known this much later. */
  cancel: Schema.optionalKey(Schema.Struct({ afterMs: milliseconds, tookMs: milliseconds })),
});
export interface MessageReport extends Schema.Schema.Type<typeof MessageReport> {}
