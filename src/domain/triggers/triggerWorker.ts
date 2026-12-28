import { Clock, DateTime, Effect, FiberMap, Schedule } from "effect";
import type { Automation } from "../../contracts/automations/automation-data";
import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import type {
  PlanHold,
  TriggerCondition,
  TriggerState,
} from "../../contracts/triggers/trigger-data";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import { PlanLimits } from "../../services/plan-limits/PlanLimits";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import type { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import type { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { CheckRunner } from "../../services/triggers/CheckRunner";
import * as automationRuns from "../automations/automationRuns";
import { applyCheck, evaluate, type Evaluation, type SessionFact } from "./conditions";
import { planHold } from "./plans";
import { tellGivenUp } from "./givenUp";
import { gatherSessionFacts } from "./sessionFacts";

/** Looking at a session reads its files. */
const sessionLook = 3_000;

type Owner =
  | { readonly kind: "message"; readonly id: ScheduledMessage["id"] }
  | { readonly kind: "automation"; readonly id: Automation["id"] };
interface Armed {
  readonly key: string;
  readonly owner: Owner;
  readonly condition: TriggerCondition;
  readonly state: TriggerState;
  /** Its model can't answer now. A message is held later, when its chat is known. */
  readonly hold?: PlanHold | undefined;
}

const isArmed = ({ trigger, sendAt, attempt, cancelRequested }: ScheduledMessage) =>
  trigger !== undefined && sendAt === undefined && !attempt && !cancelRequested;

const armed = Effect.fn("Triggers.armed")(function* () {
  const found: Armed[] = [];
  for (const message of (yield* ScheduledMessages).snapshot().messages)
    if (message.trigger && isArmed(message))
      found.push({
        key: message.id,
        owner: { kind: "message", id: message.id },
        condition: message.trigger.condition,
        state: message.trigger.state,
      });
  for (const { id, state, definition, triggerState = {} } of (yield* AutomationRecords).snapshot()
    .automations)
    if (state._tag === "active" && definition.trigger._tag === "Condition")
      found.push({
        key: id,
        owner: { kind: "automation", id },
        condition: definition.trigger.condition,
        state: triggerState,
        hold: yield* planHold(definition.task.configuration),
      });
  return found;
});

/** One write records the event and makes the message due, so a restart repeats neither. */
const applyToMessage = Effect.fn("Triggers.applyToMessage")(function* (
  id: ScheduledMessage["id"],
  condition: TriggerCondition,
  { state, cause, over }: Evaluation,
) {
  const sendAt = DateTime.formatIso(yield* DateTime.now);
  yield* (yield* ScheduledMessages).transact((messages) =>
    Effect.succeed(
      messages.flatMap((message): readonly ScheduledMessage[] => {
        const { trigger } = message;
        if (message.id !== id || !trigger || trigger.condition !== condition || !isArmed(message))
          return [message];
        if (!cause) return over ? [] : [{ ...message, trigger: { ...trigger, state } }];
        const { repeat, ...once } = trigger;
        return [
          {
            ...message,
            sendAt,
            cause,
            trigger: { ...once, state, ...(repeat && !over ? { repeat, fired: true } : null) },
          },
        ];
      }),
    ),
  );
});

const apply = Effect.fn("Triggers.apply")(function* (
  { owner, condition, state }: Armed,
  evaluation: Evaluation,
) {
  if (evaluation.state === state && !evaluation.cause && !evaluation.over) return;
  if (evaluation.cause)
    yield* Effect.logInfo("Trigger set off").pipe(
      Effect.annotateLogs({ owner: owner.kind, id: owner.id, event: evaluation.cause._tag }),
    );
  if (owner.kind === "message") return yield* applyToMessage(owner.id, condition, evaluation);
  yield* automationRuns.applyCondition(owner.id, condition, evaluation);
});

const equalStates = (left: TriggerState, right: TriggerState) =>
  JSON.stringify(left) === JSON.stringify(right);

const wait = (item: Armed, hold: PlanHold) =>
  JSON.stringify(item.state.hold) === JSON.stringify(hold)
    ? Effect.void
    : apply(item, { state: { ...item.state, hold } });

const isolated = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      Effect.logError("A trigger could not be looked at", error).pipe(
        Effect.annotateLogs({ trigger: key }),
      ),
    ),
    Effect.ignore,
  );

/** Messages and automations share one worker, so one event means the same to both. */
export const runWorker = Effect.gen(function* () {
  const runner = yield* CheckRunner;
  const limits = yield* PlanLimits;
  const checks = yield* FiberMap.make<string>();
  let sessions: ReadonlyMap<string, SessionFact> = new Map();
  let lookedAt = 0;
  const pass = Effect.fn("Triggers.pass")(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* isolated("end", giveUp(now));
    const all = yield* armed();
    if (now - lookedAt >= sessionLook) {
      sessions = yield* gatherSessionFacts(all.map(({ condition }) => condition));
      lookedAt = now;
    }
    const facts = {
      now,
      outage: limits.outage,
      session: ({ sessionId }: { readonly sessionId: string }): SessionFact =>
        sessions.get(sessionId) ?? { over: false },
    };
    const keys = new Set(all.map(({ key }) => key));
    // Canceled, paused or over: its script ends as well.
    for (const [key] of checks) if (!keys.has(key)) yield* FiberMap.remove(checks, key);
    for (const item of all) {
      const { key, condition, hold } = item;
      const { hold: before, ...rest } = item.state;
      if (before && !hold) {
        yield* isolated(key, apply(item, { state: rest }));
        continue;
      }
      const { state } = item;
      if (condition._tag !== "Check") {
        const next = evaluate(condition, state, facts);
        // The event stays, and starts the run once the plan is back.
        if (hold && next.cause) {
          yield* isolated(key, wait(item, hold));
          continue;
        }
        yield* isolated(
          key,
          apply(item, equalStates(next.state, state) ? { ...next, state } : next),
        );
        continue;
      }
      if (Date.parse(state.check?.nextRunAt ?? "") > now || FiberMap.hasUnsafe(checks, key))
        continue;
      if (hold) {
        yield* isolated(key, wait(item, hold));
        continue;
      }
      yield* runner.run(condition).pipe(
        Effect.flatMap((result) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((at) => apply(item, applyCheck(condition, state, result, at))),
          ),
        ),
        (run) => FiberMap.run(checks, key, isolated(key, run)),
      );
    }
  });
  yield* pass().pipe(
    Effect.catchCause((cause) => Effect.logError("Trigger pass failed", cause)),
    Effect.repeat(Schedule.spaced("1 second")),
  );
}).pipe(Effect.scoped);

/** One failed notice keeps the message, so the next pass tries both again. */
const giveUp = Effect.fn("Triggers.giveUp")(function* (now: number) {
  const messages = yield* ScheduledMessages;
  const over = (message: ScheduledMessage) =>
    isArmed(message) &&
    message.trigger?.until !== undefined &&
    Date.parse(message.trigger.until) <= now;
  if (!messages.snapshot().messages.some(over)) return;
  const storage = yield* Effect.context<
    ChatMemoryStorage | SessionFamilyStorage | TaskInputStorage
  >();
  yield* messages.transact((all) =>
    Effect.forEach(all.filter(over), (message) => tellGivenUp(message, now), {
      discard: true,
    }).pipe(Effect.as(all.filter((message) => !over(message))), Effect.provide(storage)),
  );
});
