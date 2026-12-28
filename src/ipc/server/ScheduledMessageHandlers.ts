import { Stream } from "effect";
import * as scheduledMessages from "../../domain/scheduled-messages/scheduledMessages";
import { plans } from "../../domain/triggers/plans";
import { ScheduledMessageRpc } from "../protocol/ScheduledMessageRpc";

export const scheduledMessageHandlers = ScheduledMessageRpc.of({
  "scheduledMessages.observe": ({ targetSessionId }) =>
    Stream.unwrap(scheduledMessages.observe(targetSessionId)),
  "scheduledMessages.list": ({ targetSessionId }) => scheduledMessages.list(targetSessionId),
  "scheduledMessages.plans": () => plans(),
  "scheduledMessages.schedule": (input) => scheduledMessages.schedule(input, "user"),
  "scheduledMessages.cancel": ({ id }) => scheduledMessages.cancel(id),
});
