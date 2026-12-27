import { applySnapshot, batch, type Snapshot } from "r-state-tree";
import type {
  ScheduledMessage as ScheduledMessageData,
  ScheduledMessageUpdate,
} from "../../contracts/scheduled-messages/scheduled-message-data";
import type { ScheduledMessageCatalog } from "../models/ScheduledMessageCatalog";
import { ScheduledMessage } from "../models/ScheduledMessage";
import type { WaitingMessages } from "../models/WaitingMessages";

/** Names every optional field, so that one the update leaves out is cleared. */
// SAFETY: RPC validates the message, and it is JSON; Snapshot's mapped type rejects its readonly
// nested records.
const messageSnapshot = (message: ScheduledMessageData) =>
  ({
    id: message.id,
    targetSessionId: message.targetSessionId,
    text: message.text,
    sendAt: message.sendAt,
    createdAt: message.createdAt,
    model: message.model,
    trigger: message.trigger,
    cause: message.cause,
    hold: message.hold,
    pendingOccurrenceId: message.pendingOccurrenceId,
    cancelRequested: message.cancelRequested,
    deliveryError: message.deliveryError,
    createdBySessionId: message.createdBySessionId,
    repeatEverySeconds: message.repeatEverySeconds,
    repeatUntil: message.repeatUntil,
  }) as ScheduledMessageData & Snapshot<ScheduledMessage>;

export function applyScheduledMessageUpdate(
  model: ScheduledMessageCatalog,
  update: ScheduledMessageUpdate,
) {
  if (update._tag === "Snapshot") {
    batch(() => {
      model.messages.splice(
        0,
        model.messages.length,
        ...update.messages.map((message) => ScheduledMessage.create(messageSnapshot(message))),
      );
    });
    return;
  }
  const event = update.event;
  batch(() => {
    if (event._tag === "Removed") {
      const index = model.messages.findIndex((message) => message.id === event.id);
      if (index >= 0) model.messages.splice(index, 1);
      return;
    }
    const index = model.messages.findIndex((message) => message.id === event.message.id);
    if (index < 0) model.messages.push(ScheduledMessage.create(messageSnapshot(event.message)));
    else applySnapshot(model.messages[index]!, messageSnapshot(event.message));
  });
}

export function applyWaitingMessagesUpdate(model: WaitingMessages, update: ScheduledMessageUpdate) {
  batch(() => {
    const { messages } = model;
    if (update._tag === "Snapshot") {
      messages.splice(0, messages.length, ...update.messages);
      return;
    }
    const { event } = update;
    const id = event._tag === "Removed" ? event.id : event.message.id;
    const index = messages.findIndex((message) => message.id === id);
    if (event._tag === "Removed") {
      if (index >= 0) messages.splice(index, 1);
    } else if (index >= 0) messages.splice(index, 1, event.message);
    else messages.push(event.message);
  });
}
