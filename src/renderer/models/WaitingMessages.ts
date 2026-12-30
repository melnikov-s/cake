import { Model, observable } from "r-state-tree";
import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";

/** What waits in every chat, for the Automations page. A loaded chat has its own projection with the
 * same IDs, so these stay plain data. */
export class WaitingMessages extends Model {
  readonly messages: ScheduledMessage[] = observable([]);
}
