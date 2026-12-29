import { Schema } from "effect";

const timestamp = Schema.String.check(
  Schema.makeFilter((value: string) => !Number.isNaN(Date.parse(value)), {
    message: "Expected a date",
  }),
);

/** One used-up limit, such as Claude's 5 hours or its week. */
const UsedUpLimit = Schema.Struct({
  id: Schema.String,
  /** The only models it covers, such as "opus". */
  scope: Schema.optionalKey(Schema.String),
  resetsAt: Schema.optionalKey(timestamp),
  refusedAt: timestamp,
  /** Refusals without a reset in the future: none was given, or it has passed. */
  refusals: Schema.Int,
  /** When to try again after such a refusal. Absent after the last try. */
  retryAt: Schema.optionalKey(timestamp),
});
interface UsedUpLimit extends Schema.Schema.Type<typeof UsedUpLimit> {}

/** The last time that a limit ended a session's turn. */
const RefusedSession = Schema.Struct({
  sessionId: Schema.String,
  at: timestamp,
  modelId: Schema.optionalKey(Schema.String),
  /** Kept here because the plan forgets its limits once it answers again. */
  resetsAt: Schema.optionalKey(timestamp),
});
interface RefusedSession extends Schema.Schema.Type<typeof RefusedSession> {}

/** The last time a plan ran out. It stays after the reset, which is an event of its own. */
export const PlanOutage = Schema.Struct({
  planId: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  hitAt: timestamp,
  limits: Schema.Array(UsedUpLimit),
  refusedAt: timestamp,
  answeredAt: Schema.optionalKey(timestamp),
  /** The latest turns that the limit ended, whatever other chats got meanwhile. */
  refusedTurnIds: Schema.optionalKey(Schema.Array(Schema.String)),
  refusedSessions: Schema.optionalKey(Schema.Array(RefusedSession)),
});
export interface PlanOutage extends Schema.Schema.Type<typeof PlanOutage> {}

/** What a provider said about one request of the user's. */
export type PlanReport =
  | {
      readonly planId: string;
      readonly refused: true;
      readonly limitId: string;
      readonly scope?: string;
      readonly resetsAt?: string;
    }
  | { readonly planId: string; readonly refused: false; readonly modelId?: string }
  /** A turn ended without a reply because of the refusal that was reported before. */
  | {
      readonly planId: string;
      /** Absent for a turn that the agent took by itself. */
      readonly refusedTurnId?: string;
      readonly refusedSession?: { readonly sessionId: string; readonly modelId?: string };
    };

export type PlanAvailability =
  | { readonly out: false }
  | {
      readonly out: true;
      /** When Cake tries again. Absent once it stopped trying. */
      readonly until?: string;
      /** The provider still refuses although the reset passed, or it named no reset. */
      readonly refused?: true;
    };

/** A provider can open a moment after the time it named. */
const resetGrace = 30_000;
const retryDelays = [2 * 60_000, 5 * 60_000, 15 * 60_000];
/** Codex gives its reset in whole minutes from now. */
const sameReset = 5 * 60_000;
/** Replies that were under way before a refusal can still end well after it. */
const lateAnswer = 60_000;
const scopes = ["opus", "sonnet", "haiku"];
const keptTurns = 200;
const keptSessions = 200;

const iso = (at: number) => new Date(at).toISOString();
const covers = ({ scope }: UsedUpLimit, modelId: string | undefined) =>
  scope === undefined ||
  modelId === undefined ||
  modelId.toLowerCase().includes(scope) ||
  // Such as "default", which can be any of them.
  !scopes.some((name) => modelId.toLowerCase().includes(name));
const opensAt = ({ refusals, retryAt, resetsAt }: UsedUpLimit) =>
  refusals > 0
    ? retryAt === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(retryAt)
    : Date.parse(resetsAt ?? "") + resetGrace;

/** A plan is back once every limit that covers the model has reset. */
export function planAvailability(
  outage: PlanOutage | undefined,
  now: number,
  modelId?: string,
): PlanAvailability {
  const closed = (outage?.limits ?? []).filter(
    (limit) => covers(limit, modelId) && opensAt(limit) > now,
  );
  if (!closed.length) return { out: false };
  const until = Math.max(...closed.map(opensAt));
  const refused = closed.some((limit) => limit.refusals > 0 && opensAt(limit) === until);
  return {
    out: true,
    ...(Number.isFinite(until) ? { until: iso(until) } : null),
    ...(refused ? { refused: true } : null),
  };
}

function refusedSession(
  { limits }: PlanOutage,
  { sessionId, modelId }: { readonly sessionId: string; readonly modelId?: string },
  now: number,
): RefusedSession {
  const resets = limits.flatMap((limit) =>
    covers(limit, modelId) && limit.resetsAt !== undefined ? [Date.parse(limit.resetsAt)] : [],
  );
  return {
    sessionId,
    at: iso(now),
    ...(modelId === undefined ? null : { modelId }),
    ...(resets.length ? { resetsAt: iso(Math.max(...resets)) } : null),
  };
}

export function applyPlanReport(
  outage: PlanOutage | undefined,
  report: PlanReport,
  now: number,
  newId: () => string,
): PlanOutage | undefined {
  if (!("refused" in report)) {
    if (!outage) return undefined;
    const { refusedTurnId, refusedSession: session } = report;
    return {
      ...outage,
      ...(refusedTurnId === undefined
        ? null
        : { refusedTurnIds: [...(outage.refusedTurnIds ?? []), refusedTurnId].slice(-keptTurns) }),
      ...(session === undefined
        ? null
        : {
            refusedSessions: [
              ...(outage.refusedSessions ?? []).filter(
                ({ sessionId }) => sessionId !== session.sessionId,
              ),
              refusedSession(outage, session, now),
            ].slice(-keptSessions),
          }),
    };
  }
  if (!report.refused) {
    if (!outage) return undefined;
    const limits = outage.limits.filter(
      (limit) =>
        !covers(limit, report.modelId) ||
        (opensAt(limit) > now &&
          limit.refusals === 0 &&
          now - Date.parse(limit.refusedAt) < lateAnswer),
    );
    // Nothing to remember about a plan that has been answering all along.
    if (limits.length === outage.limits.length) return outage;
    return { ...outage, limits, answeredAt: iso(now) };
  }
  const { planId, limitId, scope, resetsAt } = report;
  const reset = Date.parse(resetsAt ?? "");
  const known = reset > now;
  const previous = outage?.limits.find(({ id }) => id === limitId);
  const closed = planAvailability(outage, now).out;
  const again =
    previous !== undefined &&
    (known
      ? Math.abs(Date.parse(previous.resetsAt ?? "") - reset) <= sameReset
      : outage?.answeredAt === undefined);
  const waiting = previous?.retryAt !== undefined && Date.parse(previous.retryAt) > now;
  const refusals = known
    ? 0
    : ((closed || again) && previous ? previous.refusals : 0) + (waiting ? 0 : 1);
  const delay = retryDelays[refusals - 1];
  const limit: UsedUpLimit = {
    id: limitId,
    ...(scope === undefined ? null : { scope }),
    ...(resetsAt === undefined ? null : { resetsAt: iso(reset) }),
    refusedAt: iso(now),
    refusals,
    ...(known
      ? null
      : waiting
        ? { retryAt: previous?.retryAt }
        : delay === undefined
          ? null
          : { retryAt: iso(now + delay) }),
  };
  const same = outage !== undefined && (closed || again);
  return {
    planId,
    id: same ? outage.id : newId(),
    hitAt: same ? outage.hitAt : iso(now),
    limits: [...(same ? outage.limits.filter(({ id }) => id !== limitId) : []), limit],
    refusedAt: iso(now),
    ...(outage?.refusedTurnIds ? { refusedTurnIds: outage.refusedTurnIds } : null),
    ...(outage?.refusedSessions ? { refusedSessions: outage.refusedSessions } : null),
  };
}

/** Whether a turn got a refusal instead of an answer. */
export const turnRefused = (outage: PlanOutage | undefined, turnId: string) =>
  outage?.refusedTurnIds?.includes(turnId) === true;

/** The last refusal that ended a turn of this session, on whichever plan. */
export const sessionRefusal = (outages: Iterable<PlanOutage>, sessionId: string) =>
  [...outages]
    .flatMap(({ planId, refusedSessions = [] }) =>
      refusedSessions.flatMap((item) =>
        item.sessionId === sessionId ? [{ ...item, planId }] : [],
      ),
    )
    .toSorted((left, right) => left.at.localeCompare(right.at))
    .at(-1);

export const codexPlan = { id: "openai-codex", name: "ChatGPT" };

/** The plan that pays for a model, if its limits can reach Cake. */
export const planIdOf = (model: {
  readonly integration?: string | undefined;
  readonly provider?: string | undefined;
}) =>
  model.integration !== undefined && model.integration !== "pi"
    ? model.integration
    : model.provider === codexPlan.id
      ? codexPlan.id
      : undefined;

/** Pi reports ChatGPT's limit only as the text of the failed reply. */
function codexRefusal(message: string, now: number): PlanReport | undefined {
  if (!/usage limit|usage_limit_reached/i.test(message)) return undefined;
  const minutes = /try again in ~?(\d+) min/i.exec(message)?.[1];
  // Rounded to the nearest minute, so one more is never too early.
  const reset =
    minutes === undefined || minutes === "0" ? undefined : now + (Number(minutes) + 1) * 60_000;
  return {
    planId: codexPlan.id,
    refused: true,
    limitId: "usage",
    ...(reset === undefined ? null : { resetsAt: iso(reset) }),
  };
}

/** What an answer through Pi says about the ChatGPT plan. */
export function codexReport(
  answer: {
    readonly provider: string;
    readonly model: string;
    readonly stopReason: string;
    readonly errorMessage?: string;
  },
  now: number,
): PlanReport | undefined {
  if (answer.provider !== codexPlan.id) return undefined;
  if (answer.stopReason === "error") return codexRefusal(answer.errorMessage ?? "", now);
  if (answer.stopReason === "aborted") return undefined;
  return { planId: codexPlan.id, refused: false, modelId: answer.model };
}

/** Whether a turn through Pi ended with ChatGPT's refusal, and not with a reply after a retry. */
export const codexTurnReport = (
  turnId: string,
  result: { readonly stopReason: string; readonly errorMessage?: string },
  now: number,
  sessionId?: string,
): PlanReport | undefined =>
  result.stopReason === "error" && codexRefusal(result.errorMessage ?? "", now)
    ? {
        planId: codexPlan.id,
        refusedTurnId: turnId,
        ...(sessionId === undefined ? null : { refusedSession: { sessionId } }),
      }
    : undefined;
