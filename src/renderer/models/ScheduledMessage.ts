import { Model, id } from "r-state-tree";
import type { ScheduledMessage as ScheduledMessageData } from "../../contracts/scheduled-messages/scheduled-message-data";

/** Passive renderer projection of one Cake-owned scheduled message. */
export class ScheduledMessage extends Model {
  @id id = "";
  targetSessionId = "";
  text: string | undefined;
  /** Absent while it waits for its trigger. */
  sendAt: string | undefined;
  createdAt = "";
  model: ScheduledMessageData["model"];
  trigger: ScheduledMessageData["trigger"];
  cause: ScheduledMessageData["cause"];
  hold: ScheduledMessageData["hold"];
  pendingOccurrenceId: string | undefined;
  cancelRequested: boolean | undefined;
  deliveryError: string | undefined;
  createdBySessionId: string | undefined;
  repeatEverySeconds: number | undefined;
  repeatUntil: string | undefined;
}
