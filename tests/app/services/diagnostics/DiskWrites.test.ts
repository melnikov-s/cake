import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Logger, Path } from "effect";
import { expect } from "vitest";
import type { CakeEvent } from "../../../../src/contracts/application/cake-rpc-contract";
import { checkResourceUse } from "../../../../src/domain/application/resourceUse";
import {
  diskWriteLabel,
  diskWriteLedger,
  makeDiskWriteLedger,
} from "../../../../src/services/diagnostics/disk-write-ledger";
import { DiskWrites, makeDiskWritesLive } from "../../../../src/services/diagnostics/DiskWrites";
import { ProcessUse } from "../../../../src/services/diagnostics/ProcessUse";
import { makeResourceIncidentsLive } from "../../../../src/services/diagnostics/ResourceIncidents";
import { fakeApplicationState } from "../../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../../../helpers/fakes/clientEvents";
import {
  monitorOptions,
  quietMonitorsLayer,
  quietWorkLayer,
} from "../../helpers/resourceUseTestLayer";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);

/** One Cake process: `run` starts it on the profile, checks every ten minutes, and stops it. */
const profile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-disk-writes-" });
  const clock = { now: Date.parse("2026-12-20T00:00:00.000Z") };
  const notices: CakeEvent[] = [];
  const logs: unknown[] = [];
  const run = (
    duration: number,
    write: (ledger: ReturnType<typeof makeDiskWriteLedger>, step: number) => void,
    system: (step: number) => number | undefined = () => undefined,
  ) => {
    const ledger = makeDiskWriteLedger(() => clock.now);
    let step = 0;
    return Effect.gen(function* () {
      for (; step < duration / (10 * MINUTE); step++) {
        write(ledger, step);
        yield* checkResourceUse(monitorOptions());
        clock.now += 10 * MINUTE;
      }
      return yield* (yield* DiskWrites).read();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          makeDiskWritesLive({
            stateDirectory,
            ledger,
            now: () => clock.now,
            systemBytes: () => Effect.sync(() => system(step)),
          }),
          fakeClientEvents({ broadcast: (event) => void notices.push(event) }),
          makeResourceIncidentsLive(stateDirectory),
          Layer.mock(ProcessUse, { check: () => Effect.succeed(undefined) }),
          fakeApplicationState(),
          fakeCakeSessionRuntimes(),
          quietMonitorsLayer,
          quietWorkLayer,
        ).pipe(
          Layer.provideMerge(Logger.layer([Logger.make(({ message }) => void logs.push(message))])),
        ),
      ),
    );
  };
  return { clock, notices, logs, run, file: path.join(stateDirectory, "disk-writes.json") };
});

it.effect("catches 137 GB in 14 hours within the first hour, and says so once", () =>
  Effect.gen(function* () {
    const { run, notices, logs } = yield* profile;
    const incident = (ledger: ReturnType<typeof makeDiskWriteLedger>) => {
      for (let write = 0; write < 245; write++)
        ledger.record("/profile/Cake/window-state.json", 6_600_000);
    };
    yield* run(HOUR, incident);
    expect(notices).toEqual([
      {
        type: "notification",
        tone: "warning",
        title: "Cake is writing a lot to disk",
        message: expect.stringMatching(
          /^Cake wrote [\d.]+ GB to disk in the last 24 hours, mostly to Cake\/window-state\.json\./,
        ),
        resourceIncidentId: expect.any(String),
      },
    ]);
    // A restart and the remaining hours of the same problem stay quiet.
    const reading = yield* run(13 * HOUR, incident);
    expect(reading.lastDay.bytes).toBeGreaterThan(130_000_000_000);
    expect(reading.warning).toContain("GB to disk");
    expect(notices).toHaveLength(1);
    expect(logs.filter((entry) => JSON.stringify(entry).includes("Excessive"))).toEqual([
      [
        "Excessive resource use",
        expect.objectContaining({
          resource: "diskWrites",
          causes: ["Cake/window-state.json"],
          lastDay: expect.objectContaining({
            files: [
              {
                file: "Cake/window-state.json",
                bytes: expect.any(Number),
                writes: expect.any(Number),
              },
            ],
          }),
        }),
      ],
    ]);
  }).pipe(Effect.provide(platform)),
);

it.effect("catches one 9 MB file rewritten every minute, 13 GB a day", () =>
  Effect.gen(function* () {
    const { run, notices } = yield* profile;
    yield* run(DAY, (ledger) => {
      for (let write = 0; write < 10; write++)
        ledger.record("/profile/state/session-families.json", 9_000_000);
    });
    expect(notices).toHaveLength(1);
  }).pipe(Effect.provide(platform)),
);

it.effect("catches a total that no counted file explains, such as a database", () =>
  Effect.gen(function* () {
    const { run, notices, logs } = yield* profile;
    yield* run(
      DAY,
      () => {},
      (step) => step * 150_000_000,
    );
    expect(notices).toEqual([
      expect.objectContaining({ message: expect.stringMatching(/in the last 24 hours\. That/) }),
    ]);
    expect(JSON.stringify(logs)).toContain('"causes":["total"]');
  }).pipe(Effect.provide(platform)),
);

it.effect("stays quiet through a heavy day of ordinary work", () =>
  Effect.gen(function* () {
    const { run, notices } = yield* profile;
    // Every ten minutes of a whole day: 60 messages with tool calls, plus one large download.
    const reading = yield* run(
      DAY,
      (ledger) => {
        for (let turn = 0; turn < 60; turn++) {
          ledger.record("/profile/state/application.json", 400_000);
          ledger.record("/profile/logs/desktop.log", 50_000);
        }
      },
      (step) => step * 60_000_000 + (step > 10 ? 3_000_000_000 : 0),
    );
    expect(reading.lastDay.bytes).toBeGreaterThan(10_000_000_000);
    expect(reading.warning).toBeNull();
    expect(notices).toEqual([]);
  }).pipe(Effect.provide(platform)),
);

it.effect("reports a problem again when it returns after a quiet week, and each new file", () =>
  Effect.gen(function* () {
    const { run, notices, clock } = yield* profile;
    const burst = (file: string) => run(HOUR, (ledger) => ledger.record(file, 1_000_000_000));
    yield* burst("/profile/state/a.json");
    expect(notices).toHaveLength(1);
    yield* burst("/profile/state/b.json");
    expect(notices).toHaveLength(2);
    clock.now += 3 * DAY;
    yield* burst("/profile/state/a.json");
    expect(notices).toHaveLength(2);
    clock.now += 8 * DAY;
    yield* burst("/profile/state/a.json");
    expect(notices).toHaveLength(3);
  }).pipe(Effect.provide(platform)),
);

it.effect("saves its own small history hourly, and starts over if it is unreadable", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { run, file, logs } = yield* profile;
    yield* fs.writeFileString(file, "{ not json");
    // Saving goes through the ordinary writer, so the process-wide ledger counts it.
    const saves = () =>
      diskWriteLedger
        .save()
        .flatMap(({ files }) => files)
        .filter(([label]) => label === diskWriteLabel(file))
        .reduce(
          (sum, [, bytes, writes]) => ({ bytes: sum.bytes + bytes, writes: sum.writes + writes }),
          { bytes: 0, writes: 0 },
        );
    const reading = yield* run(DAY, (ledger) => {
      for (let store = 0; store < 10; store++)
        ledger.record(`/profile/state/store-${store}.json`, 1_000);
    });
    expect(reading.lastDay.countedBytes).toBeGreaterThan(1_300_000);
    expect(saves().writes).toBeLessThanOrEqual(25);
    expect(saves().bytes).toBeLessThan(400_000);
    expect(JSON.stringify(logs)).toContain("Disk write history is unreadable");
  }).pipe(Effect.provide(platform)),
);
