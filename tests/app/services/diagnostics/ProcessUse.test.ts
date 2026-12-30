import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Logger } from "effect";
import { expect, it as test } from "vitest";
import type { CakeEvent } from "../../../../src/contracts/application/cake-rpc-contract";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationStateValue,
} from "../../../../src/contracts/application/application-data";
import {
  MAIN_PROCESS,
  WIDGETS,
  WINDOWS,
  type OwnProcess,
} from "../../../../src/contracts/application/process-use";
import {
  checkResourceUse,
  readResourceIncident,
  readResourceUse,
} from "../../../../src/domain/application/resourceUse";
import { DiskWrites } from "../../../../src/services/diagnostics/DiskWrites";
import { makeDiskWriteLedger } from "../../../../src/services/diagnostics/disk-write-ledger";
import type { HostProcesses } from "../../../../src/services/diagnostics/HostProcesses";
import { noHostProcesses } from "../../../../src/services/diagnostics/HostProcesses";
import {
  nativeHelpers,
  nativeHelpersUsedSince,
  trackNativeHelper,
} from "../../../../src/services/diagnostics/native-helpers";
import {
  parseLinuxUsage,
  readProcessUsage,
} from "../../../../src/services/diagnostics/process-usage";
import {
  makeProcessMeterLive,
  ProcessMeter,
  type MeterReading,
} from "../../../../src/services/diagnostics/ProcessMeter";
import { makeProcessUseLive } from "../../../../src/services/diagnostics/ProcessUse";
import {
  makeResourceIncidentsLive,
  ResourceIncidents,
} from "../../../../src/services/diagnostics/ResourceIncidents";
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
const MB = 1_024 * 1_024;
const files = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const platform = Layer.merge(files, NodeChildProcessSpawner.layer.pipe(Layer.provide(files)));

/** What one process uses during a minute. */
type Use = Record<string, readonly [megabytes: number, cpuPercent: number]>;
const ordinary: Use = { [MAIN_PROCESS]: [180, 1], [WINDOWS]: [110, 1], Graphics: [110, 1] };

/** One Cake on one profile: `run` starts it, checks every minute with the given use, and stops it. */
const profile = Effect.fnUntraced(function* (state: Partial<ApplicationStateValue> = {}) {
  const fs = yield* FileSystem.FileSystem;
  const stateDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-process-use-" });
  const clock = { now: Date.parse("2026-12-20T00:00:00.000Z") };
  const notices: CakeEvent[] = [];
  const logs: unknown[] = [];
  const working = { sessions: [] as string[] };
  const host: { -readonly [Key in keyof HostProcesses]: HostProcesses[Key] } = {
    ...noHostProcesses,
  };
  const totals = new Map<string, number>();
  const run = <A, E = never>(
    minutes: number,
    use: (minute: number) => Use,
    then: () => Effect.Effect<
      A,
      E,
      Effect.Services<ReturnType<typeof readResourceUse | typeof readResourceIncident>>
    > = () => Effect.succeed(undefined as A),
  ) => {
    let current = use(0);
    const read = (): MeterReading => {
      const names = Object.keys(current);
      const processes = names.map((part, index): OwnProcess => ({ pid: index + 1, part }));
      return {
        processes,
        usage: {
          measure: "footprint",
          awakeMs: clock.now,
          processes: names.map((part, index) => ({
            pid: index + 1,
            startedAt: part.length,
            cpuMs: totals.get(part) ?? 0,
            memoryBytes: current[part]![0] * MB,
          })),
        },
      };
    };
    return Effect.gen(function* () {
      yield* checkResourceUse(monitorOptions(host));
      for (let minute = 0; minute < minutes; minute++) {
        current = use(minute);
        clock.now += MINUTE;
        for (const [part, [, percent]] of Object.entries(current))
          totals.set(part, (totals.get(part) ?? 0) + (percent / 100) * MINUTE);
        yield* checkResourceUse(monitorOptions(host));
      }
      return { use: yield* readResourceUse(), extra: yield* then() };
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          makeProcessUseLive({ stateDirectory, host, now: () => clock.now }).pipe(
            Layer.provide(
              Layer.succeed(ProcessMeter, ProcessMeter.of({ read: () => Effect.sync(read) })),
            ),
          ),
          Layer.succeed(
            DiskWrites,
            DiskWrites.of({
              read: () =>
                Effect.succeed({
                  ...makeDiskWriteLedger(() => clock.now).periods(),
                  countedSince: null,
                  limits: { fileBytesPerDay: 1, totalBytesPerDay: 1 },
                  warning: null,
                }),
              check: () =>
                Effect.succeed({
                  news: [],
                  reading: {
                    ...makeDiskWriteLedger(() => clock.now).periods(),
                    countedSince: null,
                    limits: { fileBytesPerDay: 1, totalBytesPerDay: 1 },
                    warning: null,
                  },
                }),
            }),
          ),
          makeResourceIncidentsLive(stateDirectory),
          fakeClientEvents({ broadcast: (event) => void notices.push(event) }),
          fakeApplicationState({}, { ...defaultApplicationState(), ...state }),
          fakeCakeSessionRuntimes({
            liveSessions: () =>
              Effect.succeed(
                working.sessions.map((sessionId) => ({
                  sessionId,
                  workingDirectory: "/project",
                  working: true,
                  lastEventAt: clock.now,
                })),
              ),
          }),
          quietMonitorsLayer,
          quietWorkLayer,
        ).pipe(
          Layer.provideMerge(Logger.layer([Logger.make(({ message }) => void logs.push(message))])),
        ),
      ),
    );
  };
  return { run, notices, logs, clock, working, host };
});

it.live("tells a spike from steady use in the averages and peaks of the last hour and day", () =>
  Effect.gen(function* () {
    const { run } = yield* profile();
    const { use } = yield* run(6 * 60, (minute) =>
      minute === 330 ? { ...ordinary, [WINDOWS]: [1_010, 121] } : ordinary,
    );
    expect(use.memory!.total.now).toBe(400 * MB);
    expect(use.memory!.total.lastHour.peak).toBe(1_300 * MB);
    expect(use.memory!.total.lastHour.average / MB).toBeCloseTo(413, -1);
    expect(use.memory!.total.lastDay.average / MB).toBeCloseTo(402.5, 0);
    expect(use.cpu!.total.now).toBeCloseTo(3);
    expect(use.cpu!.total.lastHour.peak).toBeCloseTo(123);
    expect(use.cpu!.total.lastHour.average).toBeLessThan(6);
    // Parts add up to the total, and the largest comes first.
    expect(use.memory!.parts.map(({ part }) => part)).toEqual([MAIN_PROCESS, WINDOWS, "Graphics"]);
    expect(use.memory!.parts.reduce((sum, part) => sum + part.lastDay.average, 0)).toBeCloseTo(
      use.memory!.total.lastDay.average,
      -2,
    );
    expect(use.memory!.warning).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("keeps the day's history across a restart, and forgets it after a day", () =>
  Effect.gen(function* () {
    const { run, clock } = yield* profile();
    yield* run(120, () => ({ ...ordinary, [WINDOWS]: [1_110, 1] }));
    clock.now += 2 * HOUR;
    const { use } = yield* run(5, () => ordinary);
    expect(use.memory!.total.lastDay.peak).toBe(1_400 * MB);
    expect(use.memory!.total.lastHour.peak).toBe(400 * MB);
    clock.now += 26 * HOUR;
    const later = yield* run(5, () => ordinary);
    expect(later.use.memory!.total.lastDay.peak).toBe(400 * MB);
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("reports steady growth once, with one record that names the part and how it rose", () =>
  Effect.gen(function* () {
    const { run, notices, logs } = yield* profile();
    const leak = (minute: number): Use => ({ ...ordinary, [WINDOWS]: [110 + minute * 40, 1] });
    const { extra } = yield* run(180, leak, () =>
      Effect.gen(function* () {
        const incidents = yield* ResourceIncidents;
        const [summary, ...others] = yield* incidents.list();
        const report = yield* readResourceIncident(summary!.id);
        return { summary: summary!, others, report, record: yield* incidents.get(summary!.id) };
      }),
    );
    expect(extra.others).toEqual([]);
    expect(extra.summary).toMatchObject({
      resource: "memory",
      title: "Cake is using a lot of memory",
      message: expect.stringMatching(
        /^Cake itself has used more than 3\.00 GB of memory for 15 minutes\. .*most of it in Windows/,
      ),
    });
    expect(notices).toEqual([
      expect.objectContaining({
        type: "notification",
        title: extra.summary.title,
        resourceIncidentId: extra.summary.id,
      }),
    ]);
    expect(logs.filter((entry) => JSON.stringify(entry).includes("Excessive"))).toEqual([
      ["Excessive resource use", expect.objectContaining({ incident: extra.summary.id })],
    ]);
    const rose = (extra.record!.evidence.history as { byMinute: { megabytes: Use } }).byMinute
      .megabytes[WINDOWS] as unknown as number[];
    expect(rose.at(0)!).toBeLessThan(rose.at(-1)! - 1_000);
    // What Cake was running at that moment is one more entry.
    expect(extra.record!.evidence.operations).toMatchObject({
      running: expect.any(Array),
      busiest: expect.any(Array),
    });
    expect(extra.report.prompt).toContain('"byMinute"');
    expect(extra.report.prompt).toContain(extra.summary.message);
    // A restart with the same problem stays quiet.
    yield* run(30, () => leak(120));
    expect(notices).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("reports a busy loop while nothing works, but no spike and no agent's work", () =>
  Effect.gen(function* () {
    const { run, notices, working, host } = yield* profile();
    const busy: Use = { ...ordinary, [MAIN_PROCESS]: [180, 100] };
    // Ten busy minutes out of every eleven.
    yield* run(120, (minute) => (minute % 11 === 0 ? ordinary : busy));
    working.sessions = ["agent"];
    yield* run(120, () => busy);
    working.sessions = [];
    host.inUse = () => true;
    yield* run(120, () => busy);
    expect(notices).toEqual([]);
    host.inUse = () => false;
    yield* run(60, () => busy);
    expect(notices).toEqual([
      expect.objectContaining({
        title: "Cake is keeping the processor busy",
        message: expect.stringContaining("most of it in Main process (100%)"),
      }),
    ]);
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("finds a busy loop between the turns of agents that nearly always work", () =>
  Effect.gen(function* () {
    const { run, notices, working } = yield* profile();
    yield* run(60, (minute) => {
      // Three quiet minutes out of every ten; the first of them still ends a turn.
      working.sessions = minute % 10 < 7 ? ["agent"] : [];
      return { ...ordinary, [WINDOWS]: [110, 100] };
    });
    expect(notices).toEqual([]);
    yield* run(120, (minute) => {
      working.sessions = minute % 10 < 7 ? ["agent"] : [];
      return { ...ordinary, [WINDOWS]: [110, 100] };
    });
    expect(notices).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("keeps widgets, and helpers they share, out of the total and the warnings", () =>
  Effect.gen(function* () {
    const { run, notices, host } = yield* profile();
    host.shared = () => new Set(["Graphics"]);
    const { use } = yield* run(60, () => ({
      ...ordinary,
      Graphics: [2_900, 200],
      [WIDGETS]: [9_000, 300],
    }));
    expect(use.memory!.widgets!.now).toBe(9_000 * MB);
    expect(use.cpu!.widgets!.lastHour.average).toBeCloseTo(300);
    expect(use.memory!.total.now).toBe((180 + 110 + 2_900) * MB);
    expect(use.memory!.parts.map(({ part }) => part)).not.toContain(WIDGETS);
    expect(notices).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("records and logs a problem without telling the user when alerts are off", () =>
  Effect.gen(function* () {
    const { run, notices, logs } = yield* profile({ resourceAlerts: false });
    const { use } = yield* run(20, () => ({ ...ordinary, [WINDOWS]: [4_000, 1] }));
    expect(notices).toEqual([]);
    expect(use.incidents).toHaveLength(1);
    expect(use.memory!.warning).toContain("far more than usual");
    expect(JSON.stringify(logs)).toContain("Excessive resource use");
  }).pipe(Effect.scoped, Effect.provide(files)),
);

it.live("keeps the newest incidents only, each of bounded size", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-incidents-" });
    const layer = () => makeResourceIncidentsLive(stateDirectory);
    yield* Effect.gen(function* () {
      const incidents = yield* ResourceIncidents;
      for (let index = 0; index < 25; index++)
        yield* incidents.add({
          id: `incident-${index}`,
          at: "2026-12-20T00:00:00.000Z",
          resource: "cpu",
          title: "Busy",
          message: "Busy.",
          evidence: { numbers: { index }, windows: "x".repeat(100_000) },
        });
    }).pipe(Effect.provide(layer()));
    const [list, newest, oldest] = yield* Effect.gen(function* () {
      const incidents = yield* ResourceIncidents;
      return [
        yield* incidents.list(),
        yield* incidents.get("incident-24"),
        yield* incidents.get("incident-4"),
      ] as const;
    }).pipe(Effect.provide(layer()));
    expect(list).toHaveLength(20);
    expect(oldest).toBeUndefined();
    expect(newest!.evidence).toEqual({ numbers: { index: 24 }, droppedForSize: ["windows"] });
  }).pipe(Effect.scoped, Effect.provide(files)),
);

/**
 * A process that keeps a core busy and holds 300 MB. It writes the CPU time that it has used by
 * its own count, after the time at which it started to count.
 */
const hog = () =>
  spawn(
    process.execPath,
    [
      "-e",
      `const { writeSync } = require("node:fs");
      const held = Buffer.alloc(300 * 1024 * 1024, 1);
      for (let next = 0; held; ) {
        const at = Date.now();
        const { user, system } = process.cpuUsage();
        const cpuMs = (user + system) / 1_000;
        if (cpuMs < next) continue;
        writeSync(1, at + " " + cpuMs + "\\n");
        next = cpuMs + 10;
      }`,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );

const measurable = process.platform === "darwin" || process.platform === "linux";

test.runIf(measurable)("reads real memory and CPU time for the named processes only", async () => {
  const child = hog();
  try {
    let report = { at: 0, cpuMs: 0 };
    const reports = createInterface({ input: child.stdout }).on("line", (line) => {
      const [at, cpuMs] = line.split(" ").map(Number);
      report = { at: at!, cpuMs: cpuMs! };
    });
    await once(reports, "line");
    const read = (pids: number[]) =>
      Effect.runPromise(readProcessUsage(pids).pipe(Effect.provide(platform)));
    // Linux rounds user and system time down to 10 ms each, and Cake its clock to 1 ms.
    const rounding = process.platform === "linux" ? 20 : 0;
    /** A reading, and what the process itself and Node's clock said before and after it. */
    const readBetweenReports = async () => {
      const from = { cpuMs: report.cpuMs, clock: performance.now() };
      const usage = (await read([process.pid, child.pid!]))!;
      const clock = performance.now();
      const end = Date.now();
      while (report.at <= end) await once(reports, "line");
      const to = { cpuMs: report.cpuMs, clock };
      const own = usage.processes.find(({ pid }) => pid === child.pid)!;
      // How much CPU time the process gets depends on what else runs. Mach ticks taken for
      // nanoseconds would be 42 times off.
      expect(own.cpuMs).toBeGreaterThanOrEqual(from.cpuMs - rounding);
      expect(own.cpuMs).toBeLessThanOrEqual(to.cpuMs);
      return { from, to, own, awakeMs: usage.awakeMs };
    };
    const first = await readBetweenReports();
    // Compare over a full sample window, using the process reports themselves.
    const sampleUntil = report.at + 1_000;
    while (report.at < sampleUntil) await once(reports, "line");
    const second = await readBetweenReports();
    const [before, after] = [first.own, second.own];
    const elapsed = second.awakeMs - first.awakeMs;
    expect(elapsed).toBeGreaterThan(900);
    expect(elapsed).toBeLessThanOrEqual(second.to.clock - first.from.clock + rounding);
    expect(after.cpuMs).toBeGreaterThan(before.cpuMs);
    expect(after.memoryBytes).toBeGreaterThan(300 * MB);
    expect(after.startedAt).toBe(before.startedAt);
    expect((await read([process.pid]))!.processes).toHaveLength(1);
  } finally {
    child.kill("SIGKILL");
  }
});

test.runIf(measurable)(
  "leaves out a child that nothing names, and counts a named helper",
  async () => {
    const child = hog();
    try {
      await once(child.stdout, "data");
      const parts = () =>
        Effect.runPromise(
          Effect.flatMap(ProcessMeter, (meter) => meter.read()).pipe(
            Effect.provide(
              makeProcessMeterLive({ ...noHostProcesses, list: nativeHelpers }).pipe(
                Layer.provide(platform),
              ),
            ),
          ),
        ).then((reading) =>
          reading!.usage.processes.map(
            ({ pid }) => reading!.processes.find((own) => own.pid === pid)!.part,
          ),
        );
      expect(await parts()).toEqual([MAIN_PROCESS]);
      const before = Date.now();
      const { used } = trackNativeHelper(child, "Dictation");
      expect(await parts()).toEqual([MAIN_PROCESS, "Dictation"]);
      used();
      expect(nativeHelpersUsedSince(before)).toBe(true);
      const future = Date.now() + 1;
      expect(nativeHelpersUsedSince(future)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
    expect(nativeHelpers()).toEqual([]);
  },
);

test("reads Linux's process files, also for a name with spaces and parentheses", () => {
  const stat =
    "4242 (cake (dev) 1) S 1 4242 4242 0 -1 4194304 5000 0 0 0 150 50 0 0 20 0 11 0 987654 1000000000 40000 0";
  const status = "Name:\tcake\nVmPeak:\t  900000 kB\nVmRSS:\t  204800 kB\n";
  expect(parseLinuxUsage(4242, stat, status)).toEqual({
    pid: 4242,
    startedAt: 987_654,
    cpuMs: 2_000,
    memoryBytes: 200 * MB,
  });
  expect(parseLinuxUsage(4242, stat, "Name:\tcake\n")).toBeUndefined();
});
