import { Cron, DateTime, Effect, Equal, FileSystem, Option, Result, Struct } from "effect";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  AutomationError,
  AutomationId,
  contextProjectPath,
  type Automation,
  type AutomationContext,
  type AutomationDefinition,
  type AutomationLastRun,
  type AutomationListInput,
  type AutomationSchedule,
  type AutomationRunId,
  type AutomationState,
  type AutomationSummary,
} from "../../contracts/automations/automation-data";
import type {
  AutomationCreateInput,
  AutomationHistoryInput,
  AutomationUpdateInput,
} from "../../contracts/automations/automation-control";
import { agentListPage } from "../../contracts/agent/agent-list-data";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import type { AutomationLedger } from "../../services/storage/AutomationStorage";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { planIdOf } from "../../contracts/triggers/plan-limits";
import { PlanLimits } from "../../services/plan-limits/PlanLimits";
import { initialState } from "../triggers/conditions";
import { lookForLimit, plans } from "../triggers/plans";
import { gatherSessionFacts } from "../triggers/sessionFacts";
import { AutomationConfiguration } from "../../services/automations/AutomationConfiguration";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";

export const automationError = (
  operation: string,
  message: string,
  code: AutomationError["code"] = "invalid-configuration",
) => new AutomationError({ operation, code, message });

export const lookup = Effect.fn("Automations.lookup")(function* (id: AutomationId) {
  const records = yield* AutomationRecords;
  const automation = records.snapshot().automations.find((item) => item.id === id);
  if (!automation) return yield* automationError("inspect", "Automation not found", "not-found");
  return automation;
});

export const resolveContext = Effect.fn("Automations.resolveContext")(function* (
  context: AutomationContext,
) {
  if (context._tag === "Global") return (yield* AutomationConfiguration).homeDirectory;
  const application = (yield* ApplicationState).snapshot();
  if (!application.projects.some((project) => project.path === context.projectPath))
    return yield* automationError(
      "context",
      "The selected project is no longer registered.",
      "unavailable",
    );
  if (
    !(yield* (yield* FileSystem.FileSystem)
      .exists(context.projectPath)
      .pipe(Effect.mapError((cause) => automationError("context", cause.message, "unavailable"))))
  )
    return yield* automationError(
      "context",
      "The selected project directory is missing.",
      "unavailable",
    );
  return context.projectPath;
});

export const nextScheduledAt = Effect.fn("Automations.nextScheduledAt")(function* (
  schedule: AutomationSchedule,
  afterMillis: number,
) {
  const startText = schedule._tag === "Once" ? schedule.at : schedule.startsAt;
  const parsed = DateTime.make(startText);
  if (Option.isNone(parsed))
    return yield* automationError("schedule", "Invalid schedule start time.");
  const start = DateTime.toEpochMillis(parsed.value);
  if (schedule._tag === "Once")
    return start > afterMillis ? DateTime.formatIso(parsed.value) : undefined;
  if (schedule._tag === "Interval") {
    const interval = schedule.everySeconds * 1_000;
    const next =
      start > afterMillis
        ? start
        : start + (Math.floor((afterMillis - start) / interval) + 1) * interval;
    return DateTime.formatIso(DateTime.makeUnsafe(next));
  }
  const cron = Cron.parse(schedule.expression, schedule.timeZone);
  if (Result.isFailure(cron)) return yield* automationError("schedule", cron.failure.message);
  return DateTime.formatIso(
    DateTime.makeUnsafe(Cron.next(cron.success, Math.max(afterMillis, start - 1))),
  );
});

const validate = Effect.fn("Automations.validateDefinition")(function* (
  definition: AutomationDefinition,
) {
  yield* resolveContext(definition.context);
  if (
    definition.trigger._tag === "Webhook" &&
    (definition.context._tag !== "Project" || definition.task.attachments.length !== 0)
  )
    return yield* automationError(
      "validate",
      "GitHub webhooks require a registered Project and a text-only report task.",
    );
  if (definition.trigger._tag === "Condition") {
    const { condition } = definition.trigger;
    if (condition._tag === "PlanLimitHit" || condition._tag === "PlanLimitReset") {
      const { plan } = condition;
      if (!(yield* plans()).some(({ id }) => id === plan.id))
        return yield* automationError(
          "validate",
          `Cake can't see when ${plan.name} reaches a limit.`,
        );
      if (condition._tag === "PlanLimitHit" && planIdOf(definition.task.configuration) === plan.id)
        return yield* automationError(
          "validate",
          `Choose a model on another plan. ${plan.name} can't answer when its limit is reached.`,
        );
    }
  }
  if (definition.trigger._tag === "Event") {
    const filter = definition.trigger.filter;
    if (filter.event === "session-created" && filter.contentContains !== undefined)
      return yield* automationError(
        "validate",
        "Session creation has no message content to filter.",
      );
    if (filter.scope._tag === "Global" && filter.sessionKinds.some((kind) => kind !== "cake-chat"))
      return yield* automationError(
        "validate",
        "Global event scope currently supports Cake Chat only.",
      );
    if (filter.scope._tag === "Project" && filter.sessionKinds.includes("cake-chat"))
      return yield* automationError("validate", "Global Cake Chat does not belong to a project.");
  }
});

const captureInputs = Effect.fn("Automations.captureInputs")(function* (
  id: AutomationId,
  definition: AutomationDefinition,
) {
  if (!definition.task.attachments.length) return definition;
  // The definition owns a stable input snapshot; executions receive explicit recipient grants.
  const attachments = yield* (yield* TaskInputStorage)
    .isolate(id, definition.task.attachments)
    .pipe(Effect.mapError((cause) => automationError("attachments", cause.message)));
  return { ...definition, task: { ...definition.task, attachments } };
});

export const runningRunIds = Effect.fn("Automations.runningRunIds")(function* (
  ledger: AutomationLedger,
) {
  const sessions = yield* CakeSessionRuntimes;
  const ids = yield* Effect.forEach(ledger.runs, (run) =>
    Effect.gen(function* () {
      if (
        run.status._tag === "running" ||
        (yield* sessions.currentStatus(run))?.streaming ||
        (yield* sessions.currentTurnIds(run)).length > 0
      )
        return run.id;
      return undefined;
    }),
  );
  return new Set(ids.filter((id): id is AutomationRunId => id !== undefined));
});

const waitsForOf = ({
  definition: { trigger },
  triggerState = {},
}: Automation): AutomationSummary["waitsFor"] => {
  switch (trigger._tag) {
    case "Schedule":
      return undefined;
    case "Event":
      return { _tag: "Event", event: trigger.filter.event };
    case "Webhook":
      return {
        _tag: "Webhook",
        event: trigger.filter.event,
        repository: trigger.filter.repository,
      };
    case "Condition":
      return { _tag: "Condition", condition: trigger.condition, state: triggerState };
  }
};

const sameContext = (a: AutomationContext, b: AutomationContext) =>
  contextProjectPath(a) === contextProjectPath(b);

const lastRunOf = (id: AutomationId, { runs }: AutomationLedger) => {
  let last: AutomationLastRun | undefined;
  for (const { automationId, id: runId, status } of runs) {
    if (automationId !== id || status._tag === "running") continue;
    if (last && last.finishedAt > status.finishedAt) continue;
    const { _tag: outcome, ...ended } = status;
    last = { runId, outcome, ...ended };
  }
  return last;
};

export function summarize(
  automation: Automation,
  ledger: AutomationLedger,
  running: ReadonlySet<AutomationRunId>,
): AutomationSummary {
  const summary: AutomationSummary = {
    id: automation.id,
    name: automation.definition.name,
    context: automation.definition.context,
    state: automation.state,
    activity: {
      runningSessions: ledger.runs.filter(
        (run) => run.automationId === automation.id && running.has(run.id),
      ).length,
      queuedOccurrences: ledger.occurrences.filter(
        (occurrence) =>
          occurrence.automationId === automation.id && occurrence.disposition._tag === "queued",
      ).length,
    },
  };
  if (automation.nextScheduledAt !== undefined)
    Object.assign(summary, { nextScheduledAt: automation.nextScheduledAt });
  const lastRun = lastRunOf(automation.id, ledger);
  if (lastRun) Object.assign(summary, { lastRun });
  const waitsFor = waitsForOf(automation);
  if (waitsFor) Object.assign(summary, { waitsFor });
  return summary;
}

export const list = Effect.fn("Automations.list")(function* (input: AutomationListInput) {
  const ledger = (yield* AutomationRecords).snapshot();
  const running = yield* runningRunIds(ledger);
  const context = input.context;
  const query = input.query?.toLowerCase();
  return agentListPage(
    ledger.automations
      .map((item) => summarize(item, ledger, running))
      .filter(
        (item) =>
          (!context || sameContext(context, item.context)) &&
          (!input.state || input.state === item.state._tag) &&
          (!input.runningOnly || item.activity.runningSessions > 0) &&
          (!query || item.name.toLowerCase().includes(query)),
      )
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    input,
  );
});

export const inspect = Effect.fn("Automations.inspect")(function* (id: AutomationId) {
  const automation = yield* lookup(id);
  const ledger = (yield* AutomationRecords).snapshot();
  return {
    automation,
    activity: summarize(automation, ledger, yield* runningRunIds(ledger)).activity,
  };
});

/** Starts from now: what was over before is no event. Undefined unless it waits for a condition. */
const freshTriggerState = Effect.fn("Automations.freshTriggerState")(function* (
  { trigger }: AutomationDefinition,
  now: number,
) {
  if (trigger._tag !== "Condition") return undefined;
  const { condition } = trigger;
  const limits = yield* PlanLimits;
  if (condition._tag === "PlanLimitReset") yield* lookForLimit(condition.plan.id);
  const sessions = yield* gatherSessionFacts([condition], { fresh: true });
  return initialState(condition, {
    now,
    outage: limits.outage,
    ...sessions,
  });
});

export const create = Effect.fn("Automations.create")(function* (input: AutomationCreateInput) {
  yield* validate(input.definition);
  const now = yield* DateTime.now;
  const next =
    input.definition.trigger._tag === "Schedule"
      ? yield* nextScheduledAt(input.definition.trigger.schedule, DateTime.toEpochMillis(now))
      : undefined;
  if (
    input.definition.trigger._tag === "Schedule" &&
    input.definition.trigger.schedule._tag === "Once" &&
    next === undefined
  )
    return yield* automationError("create", "A one-time schedule must be in the future.");
  const id = AutomationId.make(crypto.randomUUID());
  const definition = yield* captureInputs(id, input.definition);
  const automation: Automation = {
    id,
    definition,
    state: { _tag: definition.trigger._tag === "Webhook" ? "paused" : input.initialState },
    createdAt: DateTime.formatIso(now),
    updatedAt: DateTime.formatIso(now),
  };
  if (next !== undefined) Object.assign(automation, { nextScheduledAt: next });
  const triggerState = yield* freshTriggerState(definition, DateTime.toEpochMillis(now));
  if (triggerState) Object.assign(automation, { triggerState });
  return yield* (yield* AutomationRecords).transact((ledger) =>
    Effect.succeed({
      ledger: { ...ledger, automations: [...ledger.automations, automation] },
      result: automation,
    }),
  );
});

export const update = Effect.fn("Automations.update")(function* (input: AutomationUpdateInput) {
  yield* validate(input.definition);
  const now = yield* DateTime.now;
  const next =
    input.definition.trigger._tag === "Schedule"
      ? yield* nextScheduledAt(input.definition.trigger.schedule, DateTime.toEpochMillis(now))
      : undefined;
  if (
    input.definition.trigger._tag === "Schedule" &&
    input.definition.trigger.schedule._tag === "Once" &&
    next === undefined
  )
    return yield* automationError("update", "A one-time schedule must be in the future.");
  yield* lookup(input.automationId);
  const definition = yield* captureInputs(input.automationId, input.definition);
  const triggerState = yield* freshTriggerState(definition, DateTime.toEpochMillis(now));
  return yield* (yield* AutomationRecords).transact((ledger) =>
    Effect.gen(function* () {
      const current = ledger.automations.find((item) => item.id === input.automationId);
      if (!current) return yield* automationError("update", "Automation not found", "not-found");
      const automation: Automation = {
        ...Struct.omit(current, ["nextScheduledAt", "triggerState"]),
        definition,
        state:
          definition.trigger._tag === "Webhook" && current.state._tag !== "archived"
            ? { _tag: "paused" }
            : current.state,
        updatedAt: DateTime.formatIso(now),
      };
      if (next !== undefined) Object.assign(automation, { nextScheduledAt: next });
      // Renaming it must not repeat an event, nor forget a check that fails.
      const kept =
        current.triggerState !== undefined &&
        Equal.equals(current.definition.trigger, definition.trigger)
          ? current.triggerState
          : triggerState;
      if (kept) Object.assign(automation, { triggerState: kept });
      return {
        ledger: {
          ...ledger,
          ...(current.definition.trigger._tag === "Webhook" && definition.trigger._tag !== "Webhook"
            ? {
                webhookTriggers: (ledger.webhookTriggers ?? []).filter(
                  (item) => item.automationId !== automation.id,
                ),
                occurrences: ledger.occurrences.map((item) =>
                  item.automationId === automation.id &&
                  item.source._tag === "Webhook" &&
                  item.disposition._tag === "queued"
                    ? {
                        ...item,
                        disposition: {
                          _tag: "canceled" as const,
                          reason: "GitHub webhook trigger removed.",
                        },
                      }
                    : item,
                ),
              }
            : null),
          automations: ledger.automations.map((item) =>
            item.id === automation.id ? automation : item,
          ),
        },
        result: automation,
      };
    }),
  );
});

/** Lifecycle metadata transition. Cancellation and queued-session admission are composed by the caller. */
export const changeState = Effect.fn("Automations.changeState")(function* (
  id: AutomationId,
  state: AutomationState,
  allowWebhook = false,
) {
  const now = yield* DateTime.now;
  const triggerState =
    state._tag === "active"
      ? yield* freshTriggerState((yield* lookup(id)).definition, DateTime.toEpochMillis(now))
      : undefined;
  return yield* (yield* AutomationRecords).transact((ledger) =>
    Effect.gen(function* () {
      const current = ledger.automations.find((item) => item.id === id);
      if (!current) return yield* automationError("state", "Automation not found", "not-found");
      if (current.state._tag === "archived" && state._tag === "paused")
        return yield* automationError(
          "pause",
          "An archived automation must be restored explicitly.",
          "invalid-state",
        );
      if (
        state._tag === "active" &&
        current.definition.trigger._tag === "Webhook" &&
        (!allowWebhook || !ledger.webhookTriggers?.some((item) => item.automationId === id))
      )
        return yield* automationError(
          "activate",
          "Generate a secret and activate this webhook in Automations.",
          "invalid-state",
        );
      let automation: Automation = { ...current, state, updatedAt: DateTime.formatIso(now) };
      if (state._tag === "active") {
        automation = Struct.omit(automation, ["nextScheduledAt", "triggerState"]);
        if (triggerState) Object.assign(automation, { triggerState });
        if (current.definition.trigger._tag === "Schedule") {
          const next = yield* nextScheduledAt(
            current.definition.trigger.schedule,
            DateTime.toEpochMillis(now),
          );
          if (next !== undefined) Object.assign(automation, { nextScheduledAt: next });
        }
      }
      return {
        ledger: {
          ...ledger,
          automations: ledger.automations.map((item) => (item.id === id ? automation : item)),
          occurrences: ledger.occurrences.map((item) =>
            state._tag === "archived" &&
            item.automationId === id &&
            item.disposition._tag === "queued"
              ? {
                  ...item,
                  disposition: { _tag: "canceled" as const, reason: "Automation archived." },
                }
              : item,
          ),
        },
        result: automation,
      };
    }),
  );
});

export const history = Effect.fn("Automations.history")(function* (input: AutomationHistoryInput) {
  if (input.automationId !== undefined) yield* lookup(input.automationId);
  const ledger = (yield* AutomationRecords).snapshot();
  const query = input.query?.toLowerCase();
  const occurrences = ledger.occurrences
    .filter(
      (item) =>
        (input.automationId === undefined || item.automationId === input.automationId) &&
        (!input.context || sameContext(input.context, item.definition.context)) &&
        (!query || item.definition.name.toLowerCase().includes(query)),
    )
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.id.localeCompare(a.id));
  const page = agentListPage(occurrences, input);
  const occurrenceIds = new Set(page.items.map((item) => item.id));
  return {
    occurrences: page.items,
    runs: ledger.runs.filter((item) => occurrenceIds.has(item.occurrenceId)),
    total: page.total,
    nextOffset: page.nextOffset,
  };
});
