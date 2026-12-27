import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Plan } from "../../contracts/triggers/trigger-data";
import {
  ScheduleMessageInput,
  ScheduledMessage,
  ScheduledMessageError,
  ScheduledMessageUpdate,
} from "../../contracts/scheduled-messages/scheduled-message-data";

export const ScheduledMessageRpc = RpcGroup.make(
  Rpc.make("scheduledMessages.observe", {
    /** Without a target, what waits in every chat. */
    payload: { targetSessionId: Schema.optionalKey(ScheduleMessageInput.fields.targetSessionId) },
    success: ScheduledMessageUpdate,
    error: ScheduledMessageError,
    stream: true,
  }),
  Rpc.make("scheduledMessages.list", {
    payload: { targetSessionId: Schema.optionalKey(ScheduleMessageInput.fields.targetSessionId) },
    success: Schema.Array(ScheduledMessage),
    error: ScheduledMessageError,
  }),
  Rpc.make("scheduledMessages.plans", { success: Schema.Array(Plan) }),
  Rpc.make("scheduledMessages.schedule", {
    payload: ScheduleMessageInput,
    success: ScheduledMessage,
    error: ScheduledMessageError,
  }),
  Rpc.make("scheduledMessages.cancel", {
    payload: { id: ScheduledMessage.fields.id },
    error: ScheduledMessageError,
  }),
);
