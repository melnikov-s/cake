import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import { formatCountdown } from "../../utils/scheduled-message-time";
import {
  describeHold,
  describeWait,
  formatRepeatInterval,
  shortClock,
} from "../../utils/trigger-text";

type Identity = "id" | "targetSessionId" | "createdAt";
/** A scheduled message as a contract or as its Model. */
export type WaitingMessage = Pick<ScheduledMessage, Identity> & {
  readonly [Key in Exclude<keyof ScheduledMessage, Identity>]?: ScheduledMessage[Key] | undefined;
};

export const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** What will happen, to be followed by when: "Continue this work" "on GPT". */
export function waitingLabel(message: WaitingMessage, modelName: string | undefined) {
  if (message.text === undefined) {
    const event = message.cause?._tag ?? message.trigger?.condition._tag;
    const verb = event === "PlanLimitReset" ? "Switch back to" : "Switch to";
    return { text: `${verb} ${modelName ?? "another model"}` };
  }
  return modelName === undefined
    ? { text: message.text }
    : { text: message.text.replace(/\.$/, ""), model: `on ${modelName}` };
}

/** When it happens, or why it did not yet. */
export function waitingStatus(message: WaitingMessage, now: number) {
  if (message.cancelRequested) return "Cancelling…";
  if (message.deliveryError) return "Delivery failed";
  if (message.pendingOccurrenceId) return "Awaiting delivery";
  if (message.hold) return describeHold(message.hold);
  if (message.sendAt !== undefined) {
    const remaining = Math.max(0, Date.parse(message.sendAt) - now);
    if (remaining > 0) return `in ${formatCountdown(remaining)}`;
    return message.text === undefined ? "Switching…" : "Sending…";
  }
  return message.trigger ? describeWait(message.trigger) : "";
}

/** Hover text: the exact time, any repeat, and when it gives up. */
export function describeWaiting(message: WaitingMessage, now: number) {
  if (message.deliveryError) return `Delivery failed: ${message.deliveryError}`;
  if (message.cancelRequested) return "Cancelling pending scheduled input";
  if (message.pendingOccurrenceId)
    return "Awaiting Pi consumption; the next interval starts after delivery";
  const { trigger } = message;
  if (trigger) {
    const facts = [
      sentence(waitingStatus(message, now)),
      trigger.repeat && "each time",
      trigger.until && `gives up ${shortClock(trigger.until)}`,
    ];
    return facts.filter(Boolean).join(", ");
  }
  const verb = message.text === undefined ? "Switches" : "Sends";
  const at = message.sendAt ? new Date(message.sendAt).toLocaleString() : "";
  const due = message.hold ? `${describeHold(message.hold)}, was due ${at}` : `${verb} at ${at}`;
  if (message.repeatEverySeconds === undefined) return due;
  const until = message.repeatUntil
    ? `until ${new Date(message.repeatUntil).toLocaleString()}`
    : "until cancelled";
  return `${due}, then every ${formatRepeatInterval(message.repeatEverySeconds)} ${until}`;
}
