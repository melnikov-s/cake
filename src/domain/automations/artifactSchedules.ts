import { Cause, DateTime, Effect, Exit, Fiber, FiberMap, Schema, Struct } from "effect";
import { recordActivity } from "../../services/storage/ActivityHistory";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import {
  type ArtifactSchedule,
  ArtifactScheduleConfigureInput,
  type ArtifactScheduleIdentity,
} from "../../contracts/artifacts/artifact-schedules";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { WidgetRunGate } from "../../services/artifact-runtime/WidgetRunGate";
import { automationError, nextScheduledAt } from "./automationDefinitions";

const matches = (item: ArtifactSchedule, identity: ArtifactScheduleIdentity) =>
  item.lineageId === identity.lineageId && item.name === identity.name;

const invalidateExecution = Effect.fn("ArtifactSchedules.invalidateExecution")(function* (
  lineageId: ArtifactLineageId,
) {
  (yield* ClientEvents).broadcast({ type: "artifact-execution-invalidated", lineageId });
});

/** Reconfiguration replaces one named schedule; opening another view never creates a new identity. */
export const configureArtifactSchedule = Effect.fn("ArtifactSchedules.configure")(
  function* (input: ArtifactScheduleConfigureInput) {
    const validated = yield* Schema.decodeUnknownEffect(ArtifactScheduleConfigureInput)(input).pipe(
      Effect.mapError((cause) => automationError("artifact.schedule.configure", cause.message)),
    );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const next = yield* nextScheduledAt(validated.schedule, now);
    if (next === undefined)
      return yield* automationError(
        "artifact.schedule.configure",
        "A one-time schedule must be in the future.",
      );
    const records = yield* AutomationRecords;
    return yield* records.transact((ledger) => {
      const previous = ledger.artifactSchedules.find((item) => matches(item, validated));
      const schedule: ArtifactSchedule = {
        ...validated,
        paused: ledger.pausedArtifactIds.includes(validated.lineageId),
        nextScheduledAt: next,
      };
      if (previous !== undefined)
        Object.assign(
          schedule,
          Struct.pick(previous, ["runningSince", "lastRunAt", "lastOutcome", "lastError"]),
        );
      return Effect.succeed({
        ledger: {
          ...ledger,
          artifactSchedules: [
            ...ledger.artifactSchedules.filter((item) => !matches(item, validated)),
            schedule,
          ],
        },
        result: schedule,
      });
    });
  },
  (effect, input) => effect.pipe(Effect.tap(() => invalidateExecution(input.lineageId))),
);

export const listArtifactSchedules = Effect.fn("ArtifactSchedules.list")(function* (
  lineageId?: ArtifactLineageId,
) {
  const records = yield* AutomationRecords;
  return records
    .snapshot()
    .artifactSchedules.filter((item) => lineageId === undefined || item.lineageId === lineageId);
});

export const areArtifactSchedulesPaused = Effect.fn("ArtifactSchedules.isPaused")(function* (
  lineageId: ArtifactLineageId,
) {
  return (yield* AutomationRecords).snapshot().pausedArtifactIds.includes(lineageId);
});

export const removeArtifactSchedule = Effect.fn("ArtifactSchedules.remove")(
  function* (identity: ArtifactScheduleIdentity) {
    const records = yield* AutomationRecords;
    return yield* records.transact((ledger) =>
      Effect.succeed({
        ledger: {
          ...ledger,
          artifactSchedules: ledger.artifactSchedules.filter((item) => !matches(item, identity)),
        },
        result: undefined,
      }),
    );
  },
  (effect, identity) => effect.pipe(Effect.tap(() => invalidateExecution(identity.lineageId))),
);

/** Delete schedules before deleting the artifact's data. */
export const removeArtifactSchedules = Effect.fn("ArtifactSchedules.removeArtifact")(
  function* (lineageId: ArtifactLineageId) {
    const records = yield* AutomationRecords;
    yield* records.transact((ledger) =>
      Effect.succeed({
        ledger: {
          ...ledger,
          artifactSchedules: ledger.artifactSchedules.filter(
            (item) => item.lineageId !== lineageId,
          ),
          pausedArtifactIds: ledger.pausedArtifactIds.filter((id) => id !== lineageId),
        },
        result: undefined,
      }),
    );
  },
  (effect, lineageId) => effect.pipe(Effect.tap(() => invalidateExecution(lineageId))),
);

/** Explicit stop/resume only. UI mounts and ordinary invocations must never call resume. */
export const setArtifactSchedulesPaused = Effect.fn("ArtifactSchedules.setPaused")(
  function* (lineageId: ArtifactLineageId, paused: boolean) {
    const records = yield* AutomationRecords;
    yield* records.transact((ledger) =>
      Effect.succeed({
        ledger: {
          ...ledger,
          artifactSchedules: ledger.artifactSchedules.map((item) =>
            item.lineageId === lineageId ? { ...item, paused } : item,
          ),
          pausedArtifactIds: [
            ...ledger.pausedArtifactIds.filter((id) => id !== lineageId),
            ...(paused ? [lineageId] : []),
          ],
        },
        result: undefined,
      }),
    );
  },
  (effect, lineageId) => effect.pipe(Effect.tap(() => invalidateExecution(lineageId))),
);

/** Widgets whose due schedules are being run. The worker's scope owns it. */
export const makeArtifactScheduleRuns = () => FiberMap.make<ArtifactLineageId, void, never>();

const isDue = (item: ArtifactSchedule, now: string) =>
  !item.paused && item.nextScheduledAt !== undefined && item.nextScheduledAt <= now;

/**
 * Runs one widget's due schedules in turn: its runtime takes one call at a time, and a schedule
 * that waits for another one stays due instead of being consumed.
 * Advance accepted work past now before invoking outside the storage transaction:
 * a restart does one catch-up refresh, never a replay of every missed interval.
 * Callback admission captures the current source revision in ArtifactRuntime.
 */
const runWidgetSchedules = Effect.fn("ArtifactSchedules.runWidget")(function* <A, E, R>(
  lineageId: ArtifactLineageId,
  invoke: (schedule: ArtifactSchedule) => Effect.Effect<A, E, R>,
) {
  const nowText = DateTime.formatIso(yield* DateTime.now);
  const records = yield* AutomationRecords;
  const gate = yield* WidgetRunGate;
  const due = records
    .snapshot()
    .artifactSchedules.filter((item) => item.lineageId === lineageId && isDue(item, nowText));
  for (const candidate of due) {
    if ((yield* gate.attachedRevision(lineageId)) === undefined) return;
    const admittedAt = yield* DateTime.now;
    const startedAt = DateTime.formatIso(admittedAt);
    const schedule = yield* records.transact((ledger) =>
      Effect.gen(function* () {
        // It may have been paused, removed or reconfigured while an earlier handler ran. Only
        // consume an occurrence when this individual handler is actually admitted.
        const current = ledger.artifactSchedules.find((item) => matches(item, candidate));
        if (!current || !isDue(current, startedAt)) return { ledger, result: undefined };
        const next = yield* nextScheduledAt(current.schedule, DateTime.toEpochMillis(admittedAt));
        const advanced: ArtifactSchedule = {
          ...Struct.omit(current, ["nextScheduledAt"]),
          runningSince: startedAt,
        };
        if (next !== undefined) Object.assign(advanced, { nextScheduledAt: next });
        return {
          ledger: {
            ...ledger,
            artifactSchedules: ledger.artifactSchedules.map((item) =>
              matches(item, current) ? advanced : item,
            ),
          },
          result: current,
        };
      }),
    );
    if (!schedule) continue;
    yield* invalidateExecution(lineageId);
    // The runtime does not let a caller interrupt an admitted call. Waiting for it from another
    // fiber lets Cake quit: the runtime then ends the call itself.
    const handler = yield* invoke(schedule).pipe(Effect.forkDetach({ startImmediately: true }));
    // A defect gets a receipt too, or the schedule would look as if it were still running.
    const outcome = yield* Fiber.await(handler).pipe(
      Effect.onInterrupt(() => Effect.sync(() => handler.interruptUnsafe())),
    );
    const failure = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined;
    const receipt = Exit.isSuccess(outcome)
      ? { lastRunAt: startedAt, lastOutcome: "completed" as const }
      : {
          lastRunAt: startedAt,
          lastOutcome: "failed" as const,
          lastError: (failure instanceof Error ? failure.message : String(failure)).slice(0, 4_096),
        };
    yield* recordActivity({
      id: `widget-schedule:${JSON.stringify([lineageId, schedule.name, schedule.nextScheduledAt])}`,
      at: startedAt,
      kind: "automation",
      title: `Widget schedule · ${schedule.name}`,
      artifactLineageId: lineageId,
      trigger: `Scheduled for ${schedule.nextScheduledAt}`,
      outcome: Exit.isSuccess(outcome) ? "Completed" : "Failed",
      detail: `Handler: ${schedule.handler}${"lastError" in receipt ? ` — ${receipt.lastError}` : ""}`,
    });
    if (Exit.isFailure(outcome))
      yield* Effect.logError("Scheduled artifact handler failed", outcome.cause);
    yield* records.transact((ledger) =>
      Effect.succeed({
        ledger: {
          ...ledger,
          artifactSchedules: ledger.artifactSchedules.map((item) =>
            matches(item, schedule)
              ? { ...Struct.omit(item, ["lastError", "runningSince"]), ...receipt }
              : item,
          ),
        },
        result: undefined,
      }),
    );
    yield* invalidateExecution(lineageId);
  }
});

/**
 * Called by the existing backend automation worker, not by a renderer timer. It starts the due
 * widgets and returns: a handler may take any time, and only its own widget waits for it. A widget
 * that still runs keeps its due schedules for a later pass, so no schedule overlaps itself.
 * Schedules of unattached widgets stay dormant: never invoked and never consumed, so a restart
 * or re-attachment resumes only attached instances, with at most one catch-up.
 */
export const runArtifactSchedulePass = Effect.fn("ArtifactSchedules.runPass")(function* <A, E, R>(
  runs: Effect.Success<ReturnType<typeof makeArtifactScheduleRuns>>,
  invoke: (schedule: ArtifactSchedule) => Effect.Effect<A, E, R>,
) {
  const nowText = DateTime.formatIso(yield* DateTime.now);
  const due = (yield* AutomationRecords)
    .snapshot()
    .artifactSchedules.filter((item) => isDue(item, nowText));
  for (const lineageId of new Set(due.map((item) => item.lineageId)))
    yield* FiberMap.run(
      runs,
      lineageId,
      runWidgetSchedules(lineageId, invoke).pipe(
        Effect.tapCause((cause) => Effect.logError("Artifact schedule run failed", cause)),
        Effect.ignore,
      ),
      { onlyIfMissing: true },
    );
});

/** A handler does not outlive the backend, so one still marked as running was cut off. */
export const settleInterruptedArtifactSchedules = Effect.fn("ArtifactSchedules.settleInterrupted")(
  function* () {
    yield* (yield* AutomationRecords).transact((ledger) =>
      Effect.succeed({
        ledger: ledger.artifactSchedules.some((item) => item.runningSince !== undefined)
          ? {
              ...ledger,
              artifactSchedules: ledger.artifactSchedules.map((item): ArtifactSchedule =>
                item.runningSince === undefined
                  ? item
                  : {
                      ...Struct.omit(item, ["runningSince"]),
                      lastRunAt: item.runningSince,
                      lastOutcome: "failed",
                      lastError: "Cake stopped before this handler finished.",
                    },
              ),
            }
          : ledger,
        result: undefined,
      }),
    );
  },
);
