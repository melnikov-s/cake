import { NodeFileSystem } from "@effect/platform-node";
import { NodePath } from "@effect/platform-node-shared";
import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, FiberMap, Layer, Queue, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import type {
  ArtifactSchedule,
  ArtifactScheduleConfigureInput,
} from "../../../src/contracts/artifacts/artifact-schedules";
import {
  makeArtifactScheduleRuns,
  areArtifactSchedulesPaused,
  configureArtifactSchedule,
  listArtifactSchedules,
  removeArtifactSchedule,
  removeArtifactSchedules,
  runArtifactSchedulePass,
  setArtifactSchedulesPaused,
} from "../../../src/domain/automations/artifactSchedules";
import { runScheduleWorker } from "../../../src/domain/automations/automationWorker";
import * as definitions from "../../../src/domain/automations/automationDefinitions";
import { settledSchedulePass } from "../helpers/artifactSchedulePass";
import { widgetRunGateFake } from "../helpers/widgetRunGate";
import { automationDefinition, automationFixture } from "../helpers/automationFixture";
import { AutomationRecords } from "../../../src/services/automations/AutomationRecords";
import type { ActivityEntry } from "../../../src/contracts/application/activity-history";
import { ActivityHistory } from "../../../src/services/storage/ActivityHistory";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";
import {
  AutomationStorage,
  makeAutomationStorageLive,
  type AutomationLedger,
} from "../../../src/services/storage/AutomationStorage";

const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("weather");
const otherId = Schema.decodeUnknownSync(ArtifactLineageId)("other");
const empty: AutomationLedger = {
  automations: [],
  occurrences: [],
  runs: [],
  artifactSchedules: [],
  pausedArtifactIds: [],
};
const input = (
  overrides: Partial<ArtifactScheduleConfigureInput> = {},
): ArtifactScheduleConfigureInput => ({
  lineageId,
  name: "refresh",
  handler: "refresh",
  input: { city: "Boston" },
  schedule: { _tag: "Interval", startsAt: "2030-01-01T00:01:00.000Z", everySeconds: 60 },
  ...overrides,
});

const fixture = Effect.fn("ArtifactScheduleTest.fixture")(function* (
  persisted: Ref.Ref<AutomationLedger>,
  // Schedule mechanics tests run attached widgets unless they test the gate itself.
  gate: ReturnType<typeof widgetRunGateFake> = widgetRunGateFake([
    [lineageId, 1],
    [otherId, 1],
  ]),
) {
  const recordsContext = yield* Layer.build(
    AutomationRecords.layer.pipe(
      Layer.provide(
        Layer.succeed(AutomationStorage, {
          load: () => Ref.get(persisted),
          save: (ledger) => Ref.set(persisted, ledger),
        }),
      ),
    ),
  );
  const context = Context.merge(
    recordsContext,
    yield* Layer.build(Layer.merge(ClientEventsLive, gate.layer)),
  );
  const records = Context.get(context, AutomationRecords);
  yield* records.initialize();
  return { context, records };
});

const setup = Effect.fn("ArtifactScheduleTest.setup")(function* () {
  yield* TestClock.setTime(new Date("2030-01-01T00:00:00.000Z").getTime());
  const persisted = yield* Ref.make(empty);
  return { ...(yield* fixture(persisted)), persisted };
});

describe("deterministic artifact schedules", () => {
  it.effect("dispatches from the existing automation worker without starting Pi sessions", () =>
    Effect.gen(function* () {
      const f = yield* automationFixture();
      yield* TestClock.setTime(new Date("2030-01-01T00:00:00.000Z").getTime());
      yield* Effect.gen(function* () {
        yield* configureArtifactSchedule(input());
        const invoked = yield* Ref.make(0);
        yield* runScheduleWorker(() => Ref.update(invoked, (count) => count + 1)).pipe(
          Effect.provide(widgetRunGateFake([[lineageId, 1]]).layer),
          Effect.forkScoped,
        );
        yield* TestClock.adjust("1 minute");
        expect(yield* Ref.get(invoked)).toBe(1);
        expect(f.captured).toEqual([]);
        expect(f.records.snapshot().runs).toEqual([]);
      }).pipe(Effect.provide(f.context));
    }),
  );
  it.effect("reconfigures one stable identity without creating Pi occurrences or runs", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      yield* Effect.gen(function* () {
        yield* configureArtifactSchedule(input());
        yield* configureArtifactSchedule(input({ handler: "updated", input: { city: "NYC" } }));
        yield* configureArtifactSchedule(input({ name: "second" }));
        yield* configureArtifactSchedule(input({ lineageId: otherId }));
        expect(yield* listArtifactSchedules(lineageId)).toHaveLength(2);
        expect(yield* listArtifactSchedules()).toHaveLength(3);
        expect((yield* listArtifactSchedules(lineageId))[0]?.handler).toBe("updated");
        expect(f.records.snapshot().occurrences).toEqual([]);
        expect(f.records.snapshot().runs).toEqual([]);
        yield* removeArtifactSchedule({ lineageId, name: "second" });
        expect(yield* listArtifactSchedules(lineageId)).toHaveLength(1);
      }).pipe(Effect.provide(f.context));
    }),
  );

  it.effect("does not run early and performs only one catch-up after backend restart", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const calls = yield* Ref.make<ReadonlyArray<ArtifactSchedule>>([]);
      const invoke = (schedule: ArtifactSchedule) => Ref.update(calls, (all) => [...all, schedule]);
      yield* configureArtifactSchedule(input()).pipe(Effect.provide(f.context));
      yield* settledSchedulePass(invoke).pipe(Effect.provide(f.context));
      expect(yield* Ref.get(calls)).toHaveLength(0);
      // Backend is absent: advancing time alone cannot invoke anything.
      yield* TestClock.adjust("10 minutes");
      expect(yield* Ref.get(calls)).toHaveLength(0);
      const restarted = yield* fixture(f.persisted);
      yield* settledSchedulePass(invoke).pipe(Effect.provide(restarted.context));
      expect(yield* Ref.get(calls)).toHaveLength(1);
      expect(restarted.records.snapshot().artifactSchedules[0]?.nextScheduledAt).toBe(
        "2030-01-01T00:11:00.000Z",
      );
      yield* settledSchedulePass(invoke).pipe(Effect.provide(restarted.context));
      expect(yield* Ref.get(calls)).toHaveLength(1);
      yield* TestClock.adjust("1 minute");
      yield* settledSchedulePass(invoke).pipe(Effect.provide(restarted.context));
      expect(yield* Ref.get(calls)).toHaveLength(2);
    }),
  );

  it.effect("persists explicit pause through restart and edits until explicit resume", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      yield* Effect.gen(function* () {
        yield* setArtifactSchedulesPaused(lineageId, true);
        expect(yield* areArtifactSchedulesPaused(lineageId)).toBe(true);
        yield* configureArtifactSchedule(input());
        yield* configureArtifactSchedule(input({ handler: "edited-while-stopped" }));
      }).pipe(Effect.provide(f.context));
      yield* TestClock.adjust("10 minutes");
      const restarted = yield* fixture(f.persisted);
      const calls = yield* Ref.make(0);
      const invoke = () => Ref.update(calls, (n) => n + 1);
      yield* Effect.gen(function* () {
        // Listing/opening a view is read-only and cannot reactivate background work.
        expect((yield* listArtifactSchedules(lineageId))[0]?.paused).toBe(true);
        yield* settledSchedulePass(invoke);
        expect(yield* Ref.get(calls)).toBe(0);
        yield* setArtifactSchedulesPaused(lineageId, false);
        yield* settledSchedulePass(invoke);
        expect(yield* Ref.get(calls)).toBe(1);
      }).pipe(Effect.provide(restarted.context));
    }),
  );

  it.effect("captures admitted handler input while edits affect only future occurrences", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      yield* configureArtifactSchedule(input()).pipe(Effect.provide(f.context));
      yield* TestClock.adjust("1 minute");
      const admitted = yield* Deferred.make<ArtifactSchedule>();
      const finish = yield* Deferred.make<void>();
      const running = yield* settledSchedulePass((schedule) =>
        Deferred.succeed(admitted, schedule).pipe(Effect.andThen(Deferred.await(finish))),
      ).pipe(Effect.provide(f.context), Effect.forkChild);
      const captured = yield* Deferred.await(admitted);
      yield* configureArtifactSchedule(
        input({ handler: "new-handler", input: { city: "NYC" } }),
      ).pipe(Effect.provide(f.context));
      expect(captured.handler).toBe("refresh");
      expect(captured.input).toEqual({ city: "Boston" });
      expect(f.records.snapshot().artifactSchedules[0]?.handler).toBe("new-handler");
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(running);
    }),
  );

  it.effect(
    "removes all artifact schedules before data deletion and preserves other artifacts",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        yield* Effect.gen(function* () {
          yield* configureArtifactSchedule(input());
          yield* configureArtifactSchedule(input({ name: "second" }));
          yield* configureArtifactSchedule(input({ lineageId: otherId }));
          yield* removeArtifactSchedules(lineageId);
          expect(yield* listArtifactSchedules(lineageId)).toEqual([]);
          expect((yield* Ref.get(f.persisted)).artifactSchedules).toHaveLength(1);
          yield* TestClock.adjust("1 minute");
          const calls = yield* Ref.make<ReadonlyArray<string>>([]);
          yield* settledSchedulePass((schedule) =>
            Ref.update(calls, (all) => [...all, schedule.lineageId]),
          );
          expect(yield* Ref.get(calls)).toEqual([otherId]);
        }).pipe(Effect.provide(f.context));
      }),
  );

  it.effect(
    "fires one-time schedules once and isolates handler failure from other schedules",
    () => {
      const activity: Pick<ActivityEntry, "outcome" | "detail">[] = [];
      return Effect.gen(function* () {
        const f = yield* setup();
        yield* Effect.gen(function* () {
          yield* configureArtifactSchedule(
            input({ schedule: { _tag: "Once", at: "2030-01-01T00:01:00.000Z" } }),
          );
          yield* configureArtifactSchedule(input({ lineageId: otherId }));
          yield* TestClock.adjust("1 minute");
          const calls = yield* Ref.make<ReadonlyArray<string>>([]);
          const invoke = (schedule: ArtifactSchedule) =>
            Ref.update(calls, (all) => [...all, schedule.lineageId]).pipe(
              Effect.andThen(
                schedule.lineageId === lineageId ? Effect.fail("handler failed") : Effect.void,
              ),
            );
          yield* settledSchedulePass(invoke);
          yield* settledSchedulePass(invoke);
          expect(yield* Ref.get(calls)).toEqual([lineageId, otherId]);
          expect(f.records.snapshot().artifactSchedules[0]?.nextScheduledAt).toBeUndefined();
          expect(f.records.snapshot().artifactSchedules[0]?.lastOutcome).toBe("failed");
          expect(f.records.snapshot().artifactSchedules[0]?.lastError).toBe("handler failed");
          expect(f.records.snapshot().artifactSchedules[1]?.lastOutcome).toBe("completed");
          yield* configureArtifactSchedule(input());
          expect(
            f.records.snapshot().artifactSchedules.find((item) => item.lineageId === lineageId)
              ?.lastError,
          ).toBe("handler failed");
          yield* TestClock.adjust("1 minute");
          yield* settledSchedulePass(() => Effect.void);
          const recovered = f.records
            .snapshot()
            .artifactSchedules.find((item) => item.lineageId === lineageId);
          expect(recovered?.lastOutcome).toBe("completed");
          expect(recovered?.lastError).toBeUndefined();
          expect(activity).toEqual([
            { outcome: "Failed", detail: "Handler: refresh — handler failed" },
            { outcome: "Completed", detail: "Handler: refresh" },
            { outcome: "Completed", detail: "Handler: refresh" },
            { outcome: "Completed", detail: "Handler: refresh" },
          ]);
        }).pipe(Effect.provide(f.context));
      }).pipe(
        Effect.provideService(ActivityHistory, {
          record: ({ outcome, detail }) => {
            activity.push(outcome === undefined || detail === undefined ? {} : { outcome, detail });
          },
          list: () => Effect.succeed([]),
        }),
      );
    },
  );

  it.effect(
    "keeps an unadmitted due Once occurrence when an earlier handler pauses it, then runs it once on resume",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        yield* Effect.gen(function* () {
          const once = { _tag: "Once" as const, at: "2030-01-01T00:01:00.000Z" };
          yield* configureArtifactSchedule(input({ schedule: once }));
          yield* configureArtifactSchedule(input({ lineageId: otherId, schedule: once }));
          yield* TestClock.adjust("1 minute");
          const calls: string[] = [];
          const invoke = Effect.fn("ArtifactScheduleTest.pauseLater")(function* (
            schedule: ArtifactSchedule,
          ) {
            calls.push(schedule.lineageId);
            if (schedule.lineageId === lineageId) yield* setArtifactSchedulesPaused(otherId, true);
          });
          yield* settledSchedulePass(invoke);
          expect(calls).toEqual([lineageId]);
          expect((yield* listArtifactSchedules(otherId))[0]).toMatchObject({
            paused: true,
            nextScheduledAt: once.at,
          });
          expect((yield* listArtifactSchedules(otherId))[0]?.lastRunAt).toBeUndefined();
          yield* setArtifactSchedulesPaused(otherId, false);
          yield* settledSchedulePass(invoke);
          yield* settledSchedulePass(invoke);
          expect(calls).toEqual([lineageId, otherId]);
          expect((yield* listArtifactSchedules(otherId))[0]?.nextScheduledAt).toBeUndefined();
          expect((yield* listArtifactSchedules(otherId))[0]?.lastOutcome).toBe("completed");
        }).pipe(Effect.provide(f.context));
      }),
  );

  it.effect(
    "never runs or consumes schedules of unattached widgets; restart rehydrates only attachments",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(new Date("2030-01-01T00:00:00.000Z").getTime());
        const persisted = yield* Ref.make(empty);
        const gate = widgetRunGateFake([[lineageId, 4]]);
        const calls = yield* Ref.make<ReadonlyArray<string>>([]);
        const invoke = (schedule: ArtifactSchedule) =>
          Ref.update(calls, (all) => [...all, schedule.lineageId]);
        const f = yield* fixture(persisted, gate);
        yield* Effect.gen(function* () {
          yield* configureArtifactSchedule(input());
          yield* configureArtifactSchedule(input({ lineageId: otherId }));
        }).pipe(Effect.provide(f.context));
        yield* TestClock.adjust("1 minute");
        yield* settledSchedulePass(invoke).pipe(Effect.provide(f.context));
        expect(yield* Ref.get(calls)).toEqual([lineageId]);
        const dormant = f.records.snapshot().artifactSchedules.find((s) => s.lineageId === otherId);
        expect(dormant?.nextScheduledAt).toBe("2030-01-01T00:01:00.000Z");
        expect(dormant).not.toHaveProperty("lastRunAt");

        // Detach: later ticks of the formerly attached widget stay dormant too.
        gate.set(lineageId, undefined);
        yield* TestClock.adjust("5 minutes");
        yield* settledSchedulePass(invoke).pipe(Effect.provide(f.context));
        expect(yield* Ref.get(calls)).toEqual([lineageId]);

        // Restart with only the other widget attached: only it comes back, with one catch-up.
        const restarted = yield* fixture(persisted, widgetRunGateFake([[otherId, 1]]));
        yield* settledSchedulePass(invoke).pipe(Effect.provide(restarted.context));
        yield* settledSchedulePass(invoke).pipe(Effect.provide(restarted.context));
        expect(yield* Ref.get(calls)).toEqual([lineageId, otherId]);
      }),
  );

  it.effect("rejects invalid configuration before saving", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      yield* Effect.gen(function* () {
        const past = yield* configureArtifactSchedule(
          input({ schedule: { _tag: "Once", at: "2029-01-01T00:00:00.000Z" } }),
        ).pipe(Effect.result);
        const invalidCron = yield* configureArtifactSchedule(
          input({
            schedule: {
              _tag: "Calendar",
              expression: "invalid",
              timeZone: "UTC",
              startsAt: "2030-01-01T00:00:00.000Z",
            },
          }),
        ).pipe(Effect.result);
        const blank = yield* configureArtifactSchedule(input({ handler: "" })).pipe(Effect.result);
        expect(past._tag).toBe("Failure");
        expect(invalidCron._tag).toBe("Failure");
        expect(blank._tag).toBe("Failure");
        expect(yield* listArtifactSchedules()).toEqual([]);
      }).pipe(Effect.provide(f.context));
    }),
  );

  it.effect("migrates v1 ledgers and durably round-trips v2 schedule state", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "cake-artifact-schedules-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const document = join(directory, "automations.json");
      yield* Effect.promise(() =>
        writeFile(
          document,
          JSON.stringify({ version: 1, data: { automations: [], occurrences: [], runs: [] } }),
        ),
      );
      const storage = makeAutomationStorageLive(directory).pipe(
        Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      );
      yield* Effect.gen(function* () {
        const records = yield* AutomationRecords;
        yield* records.initialize();
        expect(records.snapshot().artifactSchedules).toEqual([]);
        yield* TestClock.setTime(new Date("2030-01-01T00:00:00.000Z").getTime());
        yield* configureArtifactSchedule(input());
        yield* setArtifactSchedulesPaused(lineageId, true);
      }).pipe(
        Effect.provide(
          Layer.merge(AutomationRecords.layer.pipe(Layer.provide(storage)), ClientEventsLive),
        ),
      );
      const stored = yield* Effect.promise(() => readFile(document, "utf8"));
      expect(JSON.parse(stored).version).toBe(2);
      const restored = yield* Effect.gen(function* () {
        const records = yield* AutomationRecords;
        yield* records.initialize();
        return records.snapshot().artifactSchedules;
      }).pipe(Effect.provide(Layer.fresh(AutomationRecords.layer.pipe(Layer.provide(storage)))));
      expect(restored).toHaveLength(1);
      expect(restored[0]?.paused).toBe(true);
      expect(restored[0]?.nextScheduledAt).toBe("2030-01-01T00:01:00.000Z");
    }),
  );
});

describe("a scheduled handler that does not return", () => {
  it.effect("leaves another widget's schedule and a prompt automation on time", () =>
    Effect.gen(function* () {
      const f = yield* automationFixture();
      yield* TestClock.setTime(new Date("2030-01-01T00:00:00.000Z").getTime());
      yield* Effect.gen(function* () {
        yield* configureArtifactSchedule(input());
        yield* configureArtifactSchedule(input({ lineageId: otherId }));
        yield* definitions.create({
          definition: automationDefinition({
            trigger: {
              _tag: "Schedule",
              schedule: { _tag: "Once", at: "2030-01-01T00:02:00.000Z" },
            },
          }),
          initialState: "active",
        });
        const calls: string[] = [];
        yield* runScheduleWorker((schedule) =>
          Effect.suspend(() => {
            calls.push(schedule.lineageId);
            return schedule.lineageId === lineageId ? Effect.never : Effect.void;
          }),
        ).pipe(Effect.forkScoped);

        yield* TestClock.adjust("1 minute");
        expect(calls).toEqual([lineageId, otherId]);
        yield* TestClock.adjust("1 minute");
        expect(calls).toEqual([lineageId, otherId, otherId]);
        yield* Queue.take(f.started);
        expect(f.captured).toHaveLength(1);
      }).pipe(
        Effect.provide(
          widgetRunGateFake([
            [lineageId, 1],
            [otherId, 1],
          ]).layer,
        ),
        Effect.provide(f.context),
      );
    }),
  );

  it.effect("is never run a second time, and may take as long as it needs", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      yield* Effect.gen(function* () {
        yield* configureArtifactSchedule(input());
        const release = yield* Deferred.make<void>();
        let calls = 0;
        const runs = yield* makeArtifactScheduleRuns();
        const pass = runArtifactSchedulePass(runs, () =>
          Effect.suspend(() => {
            calls += 1;
            return Deferred.await(release);
          }),
        );
        const schedule = () => f.records.snapshot().artifactSchedules[0];
        yield* TestClock.adjust("1 minute");
        yield* pass;
        expect(schedule()).toMatchObject({ runningSince: "2030-01-01T00:01:00.000Z" });
        expect(schedule()).not.toHaveProperty("lastOutcome");

        yield* TestClock.adjust("1 minute");
        yield* pass;
        // A reconfiguration while the handler runs is not a way around the overlap rule.
        yield* configureArtifactSchedule(input({ handler: "edited" }));
        yield* TestClock.adjust("1 day");
        yield* pass;
        expect(calls).toBe(1);
        expect(schedule()).toMatchObject({ runningSince: "2030-01-01T00:01:00.000Z" });

        yield* Deferred.succeed(release, undefined);
        yield* FiberMap.awaitEmpty(runs);
        expect(schedule()).toMatchObject({
          lastRunAt: "2030-01-01T00:01:00.000Z",
          lastOutcome: "completed",
        });
        expect(schedule()).not.toHaveProperty("runningSince");

        // The missed occurrences become one run.
        yield* pass;
        yield* FiberMap.awaitEmpty(runs);
        yield* pass;
        yield* FiberMap.awaitEmpty(runs);
        expect(calls).toBe(2);
      }).pipe(Effect.provide(f.context));
    }),
  );

  it.effect("keeps the widget's next due schedule unconsumed if it is paused meanwhile", () =>
    Effect.gen(function* () {
      const f = yield* setup();
      yield* Effect.gen(function* () {
        const once = { _tag: "Once" as const, at: "2030-01-01T00:01:00.000Z" };
        yield* configureArtifactSchedule(input({ schedule: once }));
        yield* configureArtifactSchedule(input({ name: "second", schedule: once }));
        yield* TestClock.adjust("1 minute");
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const calls: string[] = [];
        const pass = yield* settledSchedulePass((schedule) =>
          Effect.gen(function* () {
            calls.push(schedule.name);
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          }),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        yield* setArtifactSchedulesPaused(lineageId, true);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(pass);
        expect(calls).toEqual(["refresh"]);
        expect(
          (yield* listArtifactSchedules(lineageId)).find((item) => item.name === "second"),
        ).toMatchObject({ paused: true, nextScheduledAt: once.at });
      }).pipe(Effect.provide(f.context));
    }),
  );

  it.effect("reports a handler that was cut off when Cake stopped", () =>
    Effect.gen(function* () {
      const f = yield* automationFixture({
        ledger: {
          ...empty,
          artifactSchedules: [
            {
              ...input({ schedule: { _tag: "Once", at: "2030-01-01T00:01:00.000Z" } }),
              paused: false,
              runningSince: "2030-01-01T00:01:00.000Z",
            },
          ],
        },
      });
      yield* Effect.gen(function* () {
        yield* runScheduleWorker(() => Effect.die("Unexpected run")).pipe(Effect.forkScoped);
        yield* TestClock.adjust("1 second");
        const [schedule] = yield* listArtifactSchedules(lineageId);
        expect(schedule).toMatchObject({
          lastRunAt: "2030-01-01T00:01:00.000Z",
          lastOutcome: "failed",
          lastError: "Cake stopped before this handler finished.",
        });
        expect(schedule).not.toHaveProperty("runningSince");
      }).pipe(Effect.provide(widgetRunGateFake([[lineageId, 1]]).layer), Effect.provide(f.context));
    }),
  );
});
