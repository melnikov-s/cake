import type { AutomationSummary } from "../contracts/automations/automation-data";
import {
  checkStopped,
  type PlanHold,
  type SessionEnd,
  type TriggerCause,
  type TriggerCondition,
  type TriggerState,
} from "../contracts/triggers/trigger-data";

/** Compact recurring interval: `90s`, `3m`, `2h`, `7d`. */
export function formatRepeatInterval(seconds: number) {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** The time alone today, and the day with it otherwise. */
export function shortClock(iso: string, now = Date.now()) {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === new Date(now).toDateString()) return time;
  const near = Math.abs(at.getTime() - now) < 6 * 86_400_000;
  const day = at.toLocaleDateString(
    [],
    near ? { weekday: "short" } : { month: "short", day: "numeric" },
  );
  return `${day} ${time}`;
}

/** What it waits for, to follow the message: "when Claude hits its limit". */
export function describeCondition(condition: TriggerCondition) {
  switch (condition._tag) {
    case "PlanLimitHit":
      return `when ${condition.plan.name} hits its limit`;
    case "PlanLimitReset":
      return `when ${condition.plan.name}’s limit resets`;
    case "SessionFinished":
      return `when “${condition.session.title}” finishes`;
    case "SessionMerged":
      return `when “${condition.session.title}” merges`;
    case "GroupFinished":
      return `when “${condition.name}” finishes`;
    case "Check":
      return `when a check finds something`;
  }
}

/** The same with what is known by now. */
export function describeWait({
  condition,
  state,
}: {
  readonly condition: TriggerCondition;
  readonly state: TriggerState;
}) {
  const waits = describeCondition(condition);
  if (condition._tag === "GroupFinished")
    return `${waits}, ${state.finished ?? 0} of ${condition.sessions.length} done`;
  return state.expectedAt === undefined ? waits : `${waits}, about ${shortClock(state.expectedAt)}`;
}

/** How a custom check is doing: how often, when it last ran, and whether it works. */
export function describeCheck({
  condition,
  state,
}: {
  readonly condition: TriggerCondition;
  readonly state: TriggerState;
}) {
  if (condition._tag !== "Check") return undefined;
  const { lastRunAt, failure } = state.check ?? {};
  return {
    every: `every ${formatRepeatInterval(condition.everySeconds)}`,
    last: lastRunAt === undefined ? "not run yet" : `last ${shortClock(lastRunAt)}`,
    ...(failure === undefined ? null : { failure }),
    ...(checkStopped(state) ? { stopped: "paused until a run finds nothing" } : null),
  };
}

const events = {
  "user-message-received": "when a user message arrives",
  "assistant-response-completed": "when an assistant response completes",
  "session-created": "when a session is created",
};

/** What an automation without a schedule waits for. */
export function describeWaitsFor(waitsFor: NonNullable<AutomationSummary["waitsFor"]>) {
  switch (waitsFor._tag) {
    case "Event":
      return events[waitsFor.event];
    case "Webhook":
      return `on ${waitsFor.event} in ${waitsFor.repository}`;
    case "Condition":
      return describeWait(waitsFor);
  }
}

const ends = {
  finished: "finished",
  failed: "failed",
  stopped: "was stopped",
  resolved: "was resolved",
  gone: "was deleted",
} satisfies Record<SessionEnd, string>;

/** What set a message off. */
export function describeCause(cause: TriggerCause) {
  switch (cause._tag) {
    case "PlanLimitHit":
      return `${cause.plan.name} hit its limit`;
    case "PlanLimitReset":
      return `${cause.plan.name}’s limit reset`;
    case "SessionFinished":
      return `“${cause.session.title}” ${ends[cause.end]}`;
    case "SessionMerged":
      return `“${cause.session.title}” ${cause.end === "merged" ? "merged" : "was closed without merging"}`;
    case "GroupFinished": {
      const others = cause.sessions.filter(({ end }) => end !== "finished");
      const problems = others.map(({ title, end }) => `“${title}” ${ends[end]}`).join(", ");
      return `“${cause.name}” finished${problems ? `, but ${problems}` : ""}`;
    }
    case "Check":
      return "a check found something";
  }
}

/** Why something due is not sent yet. */
export function describeHold({ plan, until, refused }: PlanHold) {
  if (refused)
    return until === undefined
      ? `${plan.name} still refuses, waiting for it to answer`
      : `${plan.name} still refuses, next try ${shortClock(until)}`;
  return `${plan.name} is out${until === undefined ? "" : ` until about ${shortClock(until)}`}`;
}
