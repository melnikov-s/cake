import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import {
  checkStopped,
  checkTimeLimitSeconds,
  type TriggerCondition,
  type TriggerState,
} from "../../contracts/triggers/trigger-data";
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

/** "in 4:32", or nothing once it is due. */
export function countdown(at: string, now: number) {
  const remaining = Date.parse(at) - now;
  return remaining > 0 ? `in ${formatCountdown(remaining)}` : undefined;
}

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
    return (
      countdown(message.sendAt, now) ?? (message.text === undefined ? "Switching…" : "Sending…")
    );
  }
  return message.trigger ? describeWait(message.trigger) : "";
}

/** It waits for its time only: nothing failed, holds it or is on its way. */
export const isTimed = (message: WaitingMessage) =>
  message.sendAt !== undefined &&
  !message.trigger &&
  !message.cancelRequested &&
  !message.deliveryError &&
  !message.pendingOccurrenceId &&
  !message.hold;

/** Cake runs its check now, not only after the message that it set off is delivered. */
export const isChecking = ({ sendAt, attempt, cancelRequested }: WaitingMessage) =>
  sendAt === undefined && !attempt && !cancelRequested;

/** "every 2h until cancelled" */
export function describeRepeat({ repeatEverySeconds, repeatUntil }: WaitingMessage) {
  if (repeatEverySeconds === undefined) return undefined;
  const until = repeatUntil ? new Date(repeatUntil).toLocaleString() : "cancelled";
  return `every ${formatRepeatInterval(repeatEverySeconds)} until ${until}`;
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
  const repeat = describeRepeat(message);
  return repeat ? `${due}, then ${repeat}` : due;
}

/** Its longest run, and the time to start and stop it. After that Cake is not running it. */
const longestRun = (checkTimeLimitSeconds + 5) * 1_000;

interface CheckStatus {
  /** When it runs next, or why there is no time. */
  readonly status?: string;
  /** Only while that is a time. */
  readonly nextRunAt?: string;
}

/**
 * How a custom check is doing: how often, when it runs next and last did, and whether it works.
 * `active` is whether Cake runs it at all at the moment.
 */
export function describeCheck(
  {
    condition,
    state,
  }: {
    readonly condition: TriggerCondition;
    readonly state: TriggerState;
  },
  { now, active }: { readonly now: number; readonly active: boolean },
) {
  if (condition._tag !== "Check") return undefined;
  const { nextRunAt, lastRunAt, failure } = state.check ?? {};
  const status = (): CheckStatus => {
    if (checkStopped(state)) return { status: "paused until a run finds nothing" };
    // A held one runs once its plan is back, and the hold says when.
    if (!active || state.hold || nextRunAt === undefined) return {};
    const next = countdown(nextRunAt, now);
    if (next) return { status: `next run ${next}`, nextRunAt };
    return now - Date.parse(nextRunAt) < longestRun
      ? { status: "running now" }
      : { status: `overdue since ${shortClock(nextRunAt, now)}` };
  };
  return {
    every: `every ${formatRepeatInterval(condition.everySeconds)}`,
    last: lastRunAt === undefined ? "not run yet" : `last ${shortClock(lastRunAt, now)}`,
    ...(failure === undefined ? null : { failure }),
    ...status(),
  };
}
