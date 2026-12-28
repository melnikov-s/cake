import { Schema } from "effect";
import { SessionChatConfiguration } from "../conversations/conversation-data";
import { ScheduledBy } from "../conversations/scheduled-message-envelope";
import {
  boundedId,
  isoTimestamp,
  PlanHold,
  TriggerCause,
  TriggerCondition,
  TriggerState,
} from "../triggers/trigger-data";

/** A recurring interval is between one minute and one week. */
export const ScheduleRepeatSeconds = Schema.Int.check(
  Schema.isBetween({ minimum: 60, maximum: 604_800 }),
);

const messageText = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(100_000),
);

/** Cake-owned intent waiting to become an ordinary Pi user message, for a time or an event.
 * The target is a Project Session, permanent chat, or native Side Chat. A recurring
 * message keeps its ID and advances `sendAt` after each delivery until cancelled or
 * past `repeatUntil`. */
export const ScheduledMessage = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  targetSessionId: boundedId,
  /** Absent when only the model changes, which wakes nobody. */
  text: Schema.optionalKey(messageText),
  /** When it is due. Absent while it waits for its trigger. */
  sendAt: Schema.optionalKey(isoTimestamp),
  createdAt: isoTimestamp,
  /** The chat changes to this model before it gets the message. */
  model: Schema.optionalKey(SessionChatConfiguration),
  trigger: Schema.optionalKey(
    Schema.Struct({
      condition: TriggerCondition,
      state: TriggerState,
      repeat: Schema.optionalKey(Schema.Literal(true)),
      /** A repeating one was set off before, so its end is no surprise. */
      fired: Schema.optionalKey(Schema.Literal(true)),
      /** When it gives up. */
      until: Schema.optionalKey(isoTimestamp),
    }),
  ),
  /** What set the trigger off, from then until the message is delivered. */
  cause: Schema.optionalKey(TriggerCause),
  /** Why it is due and not sent. */
  hold: Schema.optionalKey(PlanHold),
  /** The last time it was sent to a model on a plan with limits. The message is kept until the
   * reply is over, because the plan can refuse it, and then it goes out again. */
  attempt: Schema.optionalKey(
    Schema.Struct({
      turnId: boundedId,
      planId: boundedId,
      /** The chat has it, so it waits for nothing and no list shows it. */
      read: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** Persisted before admission; retained until Pi acknowledges consumption. */
  pendingOccurrenceId: Schema.optionalKey(boundedId),
  /** After a merge, check the old conversation's receipt before any new admission. */
  pendingOccurrenceSessionId: Schema.optionalKey(boundedId),
  cancelRequested: Schema.optionalKey(Schema.Boolean),
  deliveryError: Schema.optionalKey(Schema.String),
  createdBySessionId: Schema.optionalKey(boundedId),
  /** Absent in messages from before Cake recorded it. */
  scheduledBy: Schema.optionalKey(ScheduledBy),
  repeatEverySeconds: Schema.optionalKey(ScheduleRepeatSeconds),
  repeatUntil: Schema.optionalKey(isoTimestamp),
}).check(
  Schema.makeFilter(
    ({ text, model, sendAt, trigger }) =>
      (text !== undefined || model !== undefined) &&
      (sendAt !== undefined || trigger !== undefined),
    { expected: "a text or a model, and a time or a trigger" },
  ),
);
export interface ScheduledMessage extends Schema.Schema.Type<typeof ScheduledMessage> {}

export const ScheduledMessageSnapshot = Schema.Struct({
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  messages: Schema.Array(ScheduledMessage).check(Schema.isMaxLength(10_000)),
});
export interface ScheduledMessageSnapshot extends Schema.Schema.Type<
  typeof ScheduledMessageSnapshot
> {}

const ScheduledMessageEvent = Schema.TaggedUnion({
  Upserted: { message: ScheduledMessage },
  Removed: { id: ScheduledMessage.fields.id },
});
export const ScheduledMessageUpdate = Schema.TaggedUnion({
  Snapshot: { revision: Schema.Int, messages: Schema.Array(ScheduledMessage) },
  Event: { revision: Schema.Int, event: ScheduledMessageEvent },
});
export type ScheduledMessageUpdate = Schema.Schema.Type<typeof ScheduledMessageUpdate>;

export const ScheduleMessageInput = Schema.Struct({
  targetSessionId: boundedId,
  text: Schema.optionalKey(messageText),
  sendAt: Schema.optionalKey(isoTimestamp),
  model: Schema.optionalKey(SessionChatConfiguration),
  /** Waits for this instead of a time. */
  condition: Schema.optionalKey(TriggerCondition),
  repeat: Schema.optionalKey(Schema.Boolean),
  until: Schema.optionalKey(isoTimestamp),
  createdBySessionId: Schema.optionalKey(boundedId),
  repeatEverySeconds: Schema.optionalKey(ScheduleRepeatSeconds),
  repeatUntil: Schema.optionalKey(isoTimestamp),
});
export interface ScheduleMessageInput extends Schema.Schema.Type<typeof ScheduleMessageInput> {}

/** Soonest first. What waits for an event comes last, in the order it was set. */
export const compareScheduledMessages = (
  left: { readonly sendAt?: string | undefined; readonly createdAt: string },
  right: { readonly sendAt?: string | undefined; readonly createdAt: string },
) =>
  (left.sendAt ?? "9999").localeCompare(right.sendAt ?? "9999") ||
  left.createdAt.localeCompare(right.createdAt);

export class ScheduledMessageError extends Schema.TaggedError<ScheduledMessageError>()(
  "ScheduledMessageError",
  { operation: Schema.String, message: Schema.String },
) {}
