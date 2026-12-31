import { Schema } from "effect";

export const boundedId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const label = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
export const isoTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/),
);

/** A subscription plan whose limits reach Cake with the user's own requests. */
export const Plan = Schema.Struct({
  /** An integration's ID, or the Pi provider that the plan is used through. */
  id: boundedId,
  name: label,
});
export interface Plan extends Schema.Schema.Type<typeof Plan> {}

/** Why something due waits, although nothing failed. */
export const PlanHold = Schema.Struct({
  /** The plan that is out. With two, the one that is back first. */
  plan: Plan,
  /** When Cake tries next. Absent if the plan says nothing about it. */
  until: Schema.optionalKey(isoTimestamp),
  /** The provider still refuses although the reset passed, or it named no reset. */
  refused: Schema.optionalKey(Schema.Literal(true)),
});
export interface PlanHold extends Schema.Schema.Type<typeof PlanHold> {}

/** The title is a copy from when the trigger was set, for a session that is gone by then. */
export const WatchedSession = Schema.Struct({ sessionId: boundedId, title: Schema.String });
export interface WatchedSession extends Schema.Schema.Type<typeof WatchedSession> {}

export const CheckInterval = Schema.Int.check(Schema.isBetween({ minimum: 60, maximum: 86_400 }));
/** A run that takes longer is stopped. */
export const checkTimeLimitSeconds = 60;
export const CheckScript = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000));

/** What a message or an automation waits for. */
export const TriggerCondition = Schema.TaggedUnion({
  PlanLimitHit: { plan: Plan },
  PlanLimitReset: { plan: Plan },
  SessionFinished: { session: WatchedSession },
  /** The work in this session's worktree merges, or never will. */
  SessionMerged: { session: WatchedSession },
  /** Every session of a named group. One that is gone counts as over. */
  GroupFinished: {
    name: label,
    sessions: Schema.Array(WatchedSession).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  },
  /** Fires when the script succeeds with output. */
  Check: {
    script: CheckScript,
    directory: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
    everySeconds: CheckInterval,
  },
});
export type TriggerCondition = typeof TriggerCondition.Type;
export type CheckCondition = Extract<TriggerCondition, { _tag: "Check" }>;

const SessionEnd = Schema.Literals(["finished", "failed", "stopped", "resolved", "gone"]);
export type SessionEnd = typeof SessionEnd.Type;

/** What set a trigger off. */
export const TriggerCause = Schema.TaggedUnion({
  PlanLimitHit: { plan: Plan, resetsAt: Schema.optionalKey(isoTimestamp) },
  PlanLimitReset: { plan: Plan },
  SessionFinished: { session: WatchedSession, end: SessionEnd },
  /** `not-merged`: it was resolved or deleted, or its worktree discarded, before Cake merged it. */
  SessionMerged: { session: WatchedSession, end: Schema.Literals(["merged", "not-merged"]) },
  GroupFinished: {
    name: label,
    sessions: Schema.Array(Schema.Struct({ ...WatchedSession.fields, end: SessionEnd })),
  },
  Check: { output: Schema.String },
});
export type TriggerCause = typeof TriggerCause.Type;

const CheckState = Schema.Struct({
  nextRunAt: isoTimestamp,
  lastRunAt: Schema.optionalKey(isoTimestamp),
  /** Why the last run failed. Absent after one that worked. */
  failure: Schema.optionalKey(Schema.String),
  failures: Schema.optionalKey(Schema.Int),
  /** The output that last set it off, until a run without output. */
  firedOutput: Schema.optionalKey(Schema.String),
  /** How often it was set off since a run without output. */
  streak: Schema.optionalKey(Schema.Int),
});
export interface CheckState extends Schema.Schema.Type<typeof CheckState> {}

/** What a trigger remembers between looks, so that one event sets it off once. */
export const TriggerState = Schema.Struct({
  /** The event that last set it off, or one that was over before the trigger was set. */
  lastEventId: Schema.optionalKey(Schema.String),
  check: Schema.optionalKey(CheckState),
  /** Expected time of the event, such as a limit's reset. */
  expectedAt: Schema.optionalKey(isoTimestamp),
  /** How many sessions of a group are over. */
  finished: Schema.optionalKey(Schema.Int),
  /** An automation's model is on a plan that is out, so its event waits. */
  hold: Schema.optionalKey(PlanHold),
});
export interface TriggerState extends Schema.Schema.Type<typeof TriggerState> {}

/** It was set off this often without a run that found nothing, so it waits for one. */
export const checkStopped = (state: TriggerState) => (state.check?.streak ?? 0) >= 3;

const isCondition = Schema.is(TriggerCondition);
/** Whether a form's condition has everything it needs. */
export const isCompleteCondition = (condition: TriggerCondition) =>
  isCondition(condition) &&
  (condition._tag !== "Check" ||
    (condition.script.trim() !== "" && condition.directory.startsWith("/")));
