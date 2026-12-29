import {
  checkStopped,
  type CheckCondition,
  type CheckState,
  type SessionEnd,
  type TriggerCause,
  type TriggerCondition,
  type TriggerState,
  type WatchedSession,
} from "../../contracts/triggers/trigger-data";
import { planAvailability, type PlanOutage } from "../../contracts/triggers/plan-limits";
import type { CheckResult } from "../../services/triggers/CheckRunner";

/** How a watched session is doing. `eventId` is new each time it ends. */
export type SessionFact =
  | { readonly over: false }
  | {
      readonly over: true;
      readonly end: SessionEnd;
      readonly eventId: string;
      /** It is resolved or gone, so it will not end again. */
      readonly last?: true;
    };

/** How it stands with merging the work of a watched session. */
export interface MergeFact {
  /** The last merge, new each time. */
  readonly merged?: string;
  /** It has changes since that merge. Only known when a trigger is set. */
  readonly unmergedWork?: true;
  /** It is resolved or gone, or its worktree is, so nothing more of it merges. */
  readonly closed?: true;
}

export interface TriggerFacts {
  readonly now: number;
  readonly outage: (planId: string) => PlanOutage | undefined;
  readonly session: (session: WatchedSession) => SessionFact;
  readonly merge: (session: WatchedSession) => MergeFact;
}

export interface Evaluation {
  readonly state: TriggerState;
  /** Set when an event set the trigger off. */
  readonly cause?: TriggerCause;
  /** It can never be set off again. */
  readonly over?: true;
}

const iso = (at: number) => new Date(at).toISOString();

/**
 * A limit that ended before the trigger was set is no event for it. One that is out now is. A merge
 * before that is one, unless the session has new work that is still to merge.
 */
export function initialState(condition: TriggerCondition, facts: TriggerFacts): TriggerState {
  switch (condition._tag) {
    case "PlanLimitHit":
    case "PlanLimitReset": {
      const outage = facts.outage(condition.plan.id);
      return outage && !planAvailability(outage, facts.now).out ? { lastEventId: outage.id } : {};
    }
    case "SessionMerged": {
      const { merged, unmergedWork } = facts.merge(condition.session);
      return merged !== undefined && unmergedWork ? { lastEventId: merged } : {};
    }
    case "Check":
      return { check: { nextRunAt: iso(facts.now) } };
    default:
      return {};
  }
}

const withEvent = (state: TriggerState, lastEventId: string): TriggerState => {
  const { expectedAt: _, finished: __, ...rest } = state;
  return { ...rest, lastEventId };
};

/** Looks at one trigger. Checks are looked at by their own runs. */
export function evaluate(
  condition: Exclude<TriggerCondition, CheckCondition>,
  state: TriggerState,
  facts: TriggerFacts,
): Evaluation {
  switch (condition._tag) {
    case "PlanLimitHit": {
      const outage = facts.outage(condition.plan.id);
      if (!outage || outage.id === state.lastEventId) return { state };
      const availability = planAvailability(outage, facts.now);
      const until = availability.out ? availability.until : undefined;
      return {
        state: withEvent(state, outage.id),
        cause: {
          _tag: "PlanLimitHit",
          plan: condition.plan,
          ...(until === undefined ? null : { resetsAt: until }),
        },
      };
    }
    case "PlanLimitReset": {
      const outage = facts.outage(condition.plan.id);
      if (!outage || outage.id === state.lastEventId) return { state };
      const availability = planAvailability(outage, facts.now);
      if (!availability.out)
        return {
          state: withEvent(state, outage.id),
          cause: { _tag: "PlanLimitReset", plan: condition.plan },
        };
      const { expectedAt: _, ...rest } = state;
      return {
        state:
          availability.until === undefined ? rest : { ...rest, expectedAt: availability.until },
      };
    }
    case "SessionFinished": {
      const fact = facts.session(condition.session);
      if (!fact.over) return { state };
      const over = fact.last ? { over: true as const } : null;
      if (fact.eventId === state.lastEventId) return { state, ...over };
      return {
        state: withEvent(state, fact.eventId),
        cause: { _tag: "SessionFinished", session: condition.session, end: fact.end },
        ...over,
      };
    }
    case "SessionMerged": {
      const { session } = condition;
      const { merged, closed } = facts.merge(session);
      const isNew = merged !== undefined && merged !== state.lastEventId;
      if (!isNew && !closed) return { state };
      return {
        state: withEvent(state, isNew ? merged : `${session.sessionId}:closed`),
        cause: { _tag: "SessionMerged", session, end: isNew ? "merged" : "not-merged" },
        // Nobody waits for the same work twice.
        over: true,
      };
    }
    case "GroupFinished": {
      const { name, sessions } = condition;
      const before = new Set(state.lastEventId?.split("\n"));
      const members = sessions.map((session) => ({ session, fact: facts.session(session) }));
      // A round is complete once every session has ended again.
      const ended = members.flatMap(({ session, fact }) =>
        fact.over && (fact.last || !before.has(fact.eventId)) ? [{ session, fact }] : [],
      );
      const over = members.every(({ fact }) => fact.over && fact.last)
        ? { over: true as const }
        : null;
      const eventId = ended.map(({ fact }) => fact.eventId).join("\n");
      if (ended.length < sessions.length || eventId === state.lastEventId)
        return { state: { ...state, finished: ended.length }, ...over };
      return {
        state: withEvent(state, eventId),
        cause: {
          _tag: "GroupFinished",
          name,
          sessions: ended.map(({ session, fact }) => ({ ...session, end: fact.end })),
        },
        ...over,
      };
    }
  }
}

/**
 * One run of a check. A repeating one is set off again by new output, or by the same after a run
 * without any. Without such a run it stops after a few times, because what it wakes can cause its
 * next output.
 */
export function applyCheck(
  { everySeconds }: Pick<CheckCondition, "everySeconds">,
  state: TriggerState,
  result: CheckResult,
  now: number,
): Evaluation {
  const { failure: _, failures = 0, ...previous } = state.check ?? { nextRunAt: iso(now) };
  const check: CheckState = {
    ...previous,
    lastRunAt: iso(now),
    nextRunAt: iso(now + everySeconds * 1_000),
  };
  if (result.status === "failed")
    return {
      state: { ...state, check: { ...check, failure: result.message, failures: failures + 1 } },
    };
  if (result.status === "quiet") {
    const { firedOutput: __, streak: ___, ...quiet } = check;
    return { state: { ...state, check: quiet } };
  }
  const { firedOutput, streak = 0 } = check;
  if (result.output === firedOutput || checkStopped(state)) return { state: { ...state, check } };
  return {
    state: { ...state, check: { ...check, firedOutput: result.output, streak: streak + 1 } },
    cause: { _tag: "Check", output: result.output },
  };
}
