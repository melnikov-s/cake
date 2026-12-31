import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Schema, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import type { DiagnosticsSearchInput } from "../../../../src/contracts/diagnostics/diagnostics-search";
import { discoveryResultText } from "../../../../src/contracts/agent/discovery-result-text";
import { ClientReport } from "../../../../src/contracts/diagnostics/client-report";
import { searchDiagnostics } from "../../../../src/domain/diagnostics/searchDiagnostics";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";
import { ClientReports } from "../../../../src/services/diagnostics/ClientReports";
import { makeDiagnosticsLive } from "../../../../src/services/diagnostics/DiagnosticsLive";
import { logLimits } from "../../../../src/services/diagnostics/log-budget";
import { isLongOperation } from "../../../../src/services/diagnostics/long-operations";
import { OperationTraces } from "../../../../src/services/diagnostics/OperationTraces";
import {
  makeResourceIncidentsLive,
  ResourceIncidents,
} from "../../../../src/services/diagnostics/ResourceIncidents";
import { toJsonValue } from "../../../../src/utils/to-json-value";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const START = Date.parse("2026-12-26T10:00:00Z");
const SECRET =
  "sk-live-SECRET words from a chat /Users/someone/private.txt https://x.test/?token=SECRET";

class ThingStorageError extends Schema.TaggedError<ThingStorageError>()("ThingStorageError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

const incidents = Layer.succeed(ResourceIncidents, {
  list: () => Effect.succeed([]),
  get: () => Effect.undefined,
  add: () => Effect.void,
});

/** One run of Cake's diagnostics over a log directory. */
const cake = (directory: string) =>
  Layer.mergeAll(
    incidents,
    ClientReports.layer.pipe(Layer.provideMerge(ClientConnectionsLive)),
  ).pipe(
    Layer.provideMerge(
      makeDiagnosticsLive(directory, "desktop", { isLong: isLongOperation(new Set()) }).pipe(
        Layer.provide(platform),
      ),
    ),
  );

/** Advance the save and flush deadlines. Real disk writes still need their own completion check. */
const settle = TestClock.adjust("1 second").pipe(Effect.repeat({ times: 2 }));
const temporary = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: "cake-traces-" });
});
const everythingWritten = Effect.fn(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(directory, { recursive: true });
  const files = names.filter((name) => /\.(?:json|log)$/.test(name));
  return (yield* Effect.forEach(files, (name) =>
    fs.readFileString(path.join(directory, name)),
  )).join("\n");
});
const savedFiles = Effect.fn(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs
    .readDirectory(path.join(directory, "traces"))
    .pipe(Effect.orElseSucceed((): string[] => []));
});
const fail = (operation: string) =>
  Effect.fail(new ThingStorageError({ operation: "save", message: SECRET })).pipe(
    Effect.withSpan(operation),
    Effect.exit,
  );
const page = Effect.fn(function* (input: DiagnosticsSearchInput) {
  const found = yield* searchDiagnostics(input);
  if (!("entries" in found)) throw new Error("Expected a list");
  return found;
});

/** The batch timer is virtual, but the log's writes and rotation run on the real filesystem. */
const writtenPage = (input: DiagnosticsSearchInput, count = 1) =>
  TestClock.adjust("1 second").pipe(
    Effect.andThen(page(input)),
    Effect.repeat({ until: (result) => result.total >= count, times: 100 }),
  );

/** The saver logs after closing the trace file, not when its name first appears. */
const savedCount = (directory: string, count: number) =>
  writtenPage({ since: "1d", kinds: ["log"], operation: "Saved an operation trace" }, count).pipe(
    Effect.tap(({ total }) => Effect.sync(() => expect(total).toBeGreaterThanOrEqual(count))),
    Effect.andThen(savedFiles(directory)),
  );

it.effect("saves a repeated failure once an hour with a count, also across restarts", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      yield* fail("Things.save").pipe(Effect.repeat({ times: 999 }));
      expect(yield* savedCount(directory, 1)).toHaveLength(1);
      yield* TestClock.adjust("50 minutes");
      yield* fail("Things.save");
      yield* settle;
      expect(yield* savedFiles(directory)).toHaveLength(1);
      yield* TestClock.adjust("11 minutes");
      yield* fail("Things.save");
      expect(yield* savedCount(directory, 2)).toHaveLength(2);
      const { entries } = yield* page({ since: "2h", kinds: ["trace"] });
      expect(entries[0]!.summary).toMatch(/repeated \d+ times before/);
    }).pipe(Effect.provide(cake(directory)));
    yield* Effect.gen(function* () {
      yield* fail("Things.save");
      yield* settle;
    }).pipe(Effect.provide(cake(directory)));
    expect(yield* savedFiles(directory)).toHaveLength(2);
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "limits how many different failures are saved in an hour and a day",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporary;
      yield* Effect.gen(function* () {
        for (let hour = 0; hour < 8; hour++) {
          for (let index = 0; index < 20; index++) {
            yield* fail(`Things.save${hour}x${index}`);
            if (hour < 4 && index < 12) yield* savedCount(directory, hour * 12 + index + 1);
          }
          yield* settle;
          if (hour === 0) expect(yield* savedFiles(directory)).toHaveLength(12);
          yield* TestClock.adjust("1 hour");
        }
        expect(yield* savedFiles(directory)).toHaveLength(48);
      }).pipe(Effect.provide(cake(directory)));
    }).pipe(Effect.provide(platform)),
  60_000,
);

it.effect("never writes or shows what attributes, errors and log data say", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan({
        sessionId: SECRET,
        prompt: SECRET,
        command: SECRET,
        "cake.action": `click ${SECRET}`,
        token: "SECRET",
        attempts: 3,
      }).pipe(
        Effect.andThen(
          Effect.fail(Object.assign(new Error(SECRET), { code: SECRET, operation: SECRET })),
        ),
        Effect.withSpan("Chat.send"),
        Effect.exit,
      );
      const stack = new Error(`${SECRET}\n    at SECRET (file:///Users/me/out/SECRET.js:1:1)`);
      yield* Effect.die(stack).pipe(Effect.withSpan("Chat.other"), Effect.exit);
      const files = yield* savedCount(directory, 2);
      expect(files).toHaveLength(2);
      const written = yield* everythingWritten(directory);
      expect(written).toContain("Chat.send");
      expect(written).toContain('"attempts":3');
      expect(written).not.toMatch(/SECRET|someone|words|x\.test/);

      // Even the raw operational file now withholds unknown payloads.
      yield* Effect.logWarning("Could not send", { prompt: SECRET, note: "SECRET", tries: 2 });
      yield* Effect.logWarning(new Error(SECRET));
      const { entries } = yield* writtenPage({ kinds: ["log"] }, 2);
      expect(entries.map(({ summary }) => summary)).toEqual([
        expect.stringMatching(/^warning: \(no fixed text\) Error/),
        "warning: Could not send tries=2",
      ]);
      for (const { id } of entries) {
        const shown = JSON.stringify(yield* searchDiagnostics({ id }));
        expect(shown).not.toMatch(/SECRET|someone|words|x\.test/);
      }
      expect(yield* everythingWritten(directory)).not.toMatch(/SECRET|someone|words|x\.test/);
      expect(yield* searchDiagnostics({ id: entries[1]!.id })).toMatchObject({
        fields: { tries: 2 },
        notes: ["In desktop.log."],
      });
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("reads a session's queue timeline by turn and batch after restart", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const session = { sessionId: "work", turnId: "turn-1" };
    const batch = { ...session, batchId: "batch-1" };
    yield* Effect.gen(function* () {
      yield* Effect.logInfo("Merge queue decision", {
        ...session,
        reason: "session-busy",
      });
      yield* Effect.logInfo("Merge queue decision", {
        ...session,
        reason: "timer",
        startsAt: START + 60_000,
        workingSessions: 1,
        readySessions: 2,
        triggerSessions: 3,
      });
      yield* Effect.logInfo("Merge queue batch started", { ...batch, source: "timer" });
      yield* Effect.logInfo("Merge queue publication", {
        ...batch,
        reason: "landed",
        commandLine: SECRET,
      });
    }).pipe(Effect.provide(cake(directory)));
    const timeline = (filter: DiagnosticsSearchInput) =>
      page({ ...filter, order: "oldest" }).pipe(
        Effect.map(({ entries }) => entries.map((item) => item.summary)),
        Effect.provide(cake(directory)),
      );
    const lines = yield* timeline({ sessionId: "work" });
    expect(lines).toEqual([
      "info: Merge queue decision turnId=turn-1 reason=session-busy",
      "info: Merge queue decision turnId=turn-1 reason=timer startsAt=2026-12-26T10:01:00.000Z workingSessions=1 readySessions=2 triggerSessions=3",
      "info: Merge queue batch started turnId=turn-1 batchId=batch-1 source=timer",
      "info: Merge queue publication turnId=turn-1 batchId=batch-1 reason=landed",
    ]);
    expect(yield* timeline({ turnId: "turn-1" })).toEqual(lines);
    expect(yield* timeline({ batchId: "batch-1" })).toEqual(lines.slice(2));
    expect(yield* everythingWritten(directory)).not.toContain("SECRET");
  }).pipe(Effect.provide(platform)),
);

/** The log as it is after exactly this much was written since the start of the UTC day. */
const fillLog = Effect.fn(function* (directory: string, bytes: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const line = (note: string) =>
    `${JSON.stringify({ timestamp: "2026-12-26T00:00:01.000Z", level: "INFO", message: ["Filler", { note }], event: "Filler" })}\n`;
  const usual = line("x".repeat(900));
  const rest = bytes % usual.length;
  yield* fs.writeFileString(
    path.join(directory, "desktop.log"),
    line("x".repeat(900 + rest)) + usual.repeat(Math.floor(bytes / usual.length) - 1),
  );
});

it.effect("after routine entries used their share, errors are kept and the gap is reported", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* fillLog(directory, logLimits.operational * 0.75 - logLimits.notice);
    yield* Effect.gen(function* () {
      expect((yield* page({ level: "info" })).gaps).toBeUndefined();
      yield* Effect.logInfo("Routine");
      yield* settle;
      // Search a full hour that excludes the original notice.
      yield* TestClock.adjust("65 minutes");
      yield* Effect.logError("Thing broke");
      const found = yield* writtenPage({ since: "1h", level: "info", kinds: ["log"] });
      expect(found.entries.map(({ summary }) => summary)).toEqual(["error: Thing broke"]);
      expect(found.gaps).toEqual([
        "desktop.log reached its daily size limit for routine entries at 2026-12-26T10:00:00.000Z. Until 2026-12-27T00:00:00.000Z, info entries were left out, so a missing one proves nothing.",
      ]);
      // Nothing is missing among warnings and errors.
      expect((yield* page({ since: "1h" })).gaps).toBeUndefined();
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("a search over the time after the log was full says that silence proves nothing", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const gap =
      "desktop.log reached its daily size limit at 2026-12-26T10:00:00.000Z. Until 2026-12-27T00:00:00.000Z, entries were left out, errors too, so missing entries prove nothing.";
    yield* fillLog(directory, logLimits.operational - logLimits.notice);
    yield* Effect.gen(function* () {
      yield* Effect.logError("Lost");
      yield* settle;
    }).pipe(Effect.provide(cake(directory)));
    // Restart before midnight. Move the clock while the logger is closed rather than
    // running its 250 ms batch timer through fourteen idle hours.
    yield* TestClock.setTime(Date.parse("2026-12-26T23:55:00Z"));
    yield* Effect.gen(function* () {
      for (let index = 0; index < 20; index++) yield* Effect.logError(`Lost ${index}`);
      yield* settle;
      const found = yield* page({ since: "1h", kinds: ["log"] });
      expect(found.entries.filter(({ summary }) => summary.includes("Lost"))).toEqual([]);
      expect(found.gaps).toEqual([gap]);
      expect(
        discoveryResultText(
          "diagnostics.search",
          toJsonValue({ ok: true, command: "diagnostics.search", value: found }),
        ),
      ).toContain(`gap: ${gap}`);
      expect((yield* page({ until: "2026-12-26T09:59:00Z", since: "1d" })).gaps).toBeUndefined();
      expect((yield* page({ since: "1h", kinds: ["trace"] })).gaps).toBeUndefined();
      yield* fail("Things.write");
      const [saved] = (yield* writtenPage({ kinds: ["trace"], operation: "Things.write" })).entries;
      expect(yield* searchDiagnostics({ id: saved!.id })).toMatchObject({ notes: [gap] });

      const { size } = yield* (yield* FileSystem.FileSystem).stat(
        (yield* Path.Path).join(directory, "desktop.log"),
      );
      expect(Number(size)).toBeLessThanOrEqual(logLimits.operational);
      yield* TestClock.setTime(Date.parse("2026-12-27T00:00:01Z"));
      yield* Effect.logError("Recorded again");
      // The first entry of a new day waits for the previous day's files to rotate.
      const next = yield* writtenPage({ since: "2026-12-27T00:00:00Z", kinds: ["log"] });
      expect(next.entries.map(({ summary }) => summary)).toEqual(["error: Recorded again"]);
      expect(next.gaps).toBeUndefined();
      expect((yield* page({ since: "1d" })).gaps).toEqual([gap]);
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("finds a failure by time, session, operation and error, then shows its cause", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const sessionId = "3f0c8f6e-6f0e-4a53-8d5a-111111111111";
    const trace = "ab".repeat(16);
    yield* Effect.gen(function* () {
      yield* Effect.gen(function* () {
        yield* Effect.annotateCurrentSpan({ sessionId, "cake.action": "click button" });
        yield* Effect.logInfo("Saving a thing", { attempt: 1 });
        return yield* fail("Things.write").pipe(Effect.flatten);
      }).pipe(
        Effect.withSpan("CakeRpcServer.things.save", {
          parent: Tracer.externalSpan({ traceId: trace, spanId: "0".repeat(16) }),
        }),
        Effect.exit,
      );
      yield* Effect.logInfo("Unrelated");
      yield* savedCount(directory, 1);
      yield* TestClock.adjust("1 second").pipe(
        Effect.andThen(page({ trace })),
        Effect.repeat({
          until: (result) => result.entries.filter((entry) => entry.kind === "log").length >= 2,
          times: 100,
        }),
      );
      const matches = Effect.fn(function* (input: DiagnosticsSearchInput) {
        return (yield* page({ kinds: ["trace"], ...input })).total;
      });
      expect(yield* matches({})).toBe(1);
      expect(yield* matches({ sessionId, operation: "things.WRITE", error: "storage" })).toBe(1);
      expect(yield* matches({ sessionId: "other" })).toBe(0);
      expect(yield* matches({ operation: "Other" })).toBe(0);
      expect(yield* matches({ error: "TypeError" })).toBe(0);
      expect(yield* matches({ until: "5m" })).toBe(0);
      expect((yield* page({ kinds: ["operation"] })).entries).toMatchObject([
        { kind: "operation", trace, summary: expect.stringContaining("things.save") },
      ]);
      const { entries } = yield* page({ trace });
      expect(entries.map(({ kind }) => kind).toSorted()).toEqual([
        "log",
        "log",
        "operation",
        "operation",
        "trace",
      ]);
      const saved = entries.find(({ kind }) => kind === "trace")!;
      expect(saved.summary).toMatch(
        /^failed: CakeRpcServer\.things\.save after \S+ ms action="click button" in Things\.write ThingStorageError/,
      );
      expect(yield* searchDiagnostics({ id: saved.id })).toMatchObject({
        sessionId,
        timeline: [
          expect.stringContaining("CakeRpcServer.things.save [failed ThingStorageError"),
          expect.stringMatching(/^ {2}\+.*Things\.write \[failed ThingStorageError/),
        ],
        log: [
          { summary: "info: Saving a thing attempt=1" },
          { summary: expect.stringContaining("Saved an operation trace") },
        ],
      });
      expect(yield* searchDiagnostics({ id: trace })).toMatchObject({
        timeline: [expect.anything(), expect.anything()],
        notes: [`Saved as ${saved.id}`],
      });
      expect(yield* Effect.flip(searchDiagnostics({ id: "gone" }))).toMatchObject({
        message: expect.stringContaining("Nothing is recorded"),
      });
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("an error that a boundary logged is saved; an expected warning is not", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      yield* Effect.logWarning("Will retry").pipe(Effect.withSpan("Worker.first"));
      yield* Effect.fail("nope").pipe(
        Effect.catch((error) => Effect.logError("Pass failed", error)),
        Effect.withSpan("Worker.second"),
      );
      yield* savedCount(directory, 1);
      const { entries } = yield* page({ kinds: ["trace"] });
      expect(entries.map(({ summary }) => summary)).toEqual([
        expect.stringMatching(/^logged-error: Worker\.second/),
      ]);
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("a directory that cannot be written costs nothing but the trace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* temporary;
    yield* fs.writeFileString(path.join(directory, "traces"), "a file, not a directory");
    yield* Effect.gen(function* () {
      expect(yield* fail("Things.save")).toMatchObject({ _tag: "Failure" });
      expect((yield* writtenPage({ kinds: ["log"] })).entries[0]!.summary).toContain(
        "Could not save an operation trace",
      );
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("adds what Cake was busy with to a resource incident", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      yield* Effect.void.pipe(Effect.withSpan("Worker.pass"), Effect.repeat({ times: 299 }));
      const snapshot = yield* (yield* OperationTraces).saveForResource("cpu");
      expect(snapshot.busiest[0]).toMatchObject({ name: "Worker.pass", count: 300 });
      const traces = yield* OperationTraces;
      const repeated = yield* Effect.all(
        [traces.saveForResource("cpu"), traces.saveForResource("cpu")],
        { concurrency: "unbounded" },
      );
      expect(repeated.map((item) => item.savedTrace)).toEqual([undefined, undefined]);
      expect(yield* savedFiles(directory)).toHaveLength(1);
      expect(yield* (yield* OperationTraces).read(snapshot.savedTrace!)).toMatchObject({
        reason: "resource",
        operation: "cpu",
      });
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("counts rewritten incident bytes across restarts, not just the last file", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const fs = yield* FileSystem.FileSystem;
    const file = (yield* Path.Path).join(directory, "resource-incidents.json");
    let written = 0;
    let previous = "";
    for (let n = 0; n < 20; n++) {
      yield* Effect.gen(function* () {
        const incidents = yield* ResourceIncidents;
        yield* incidents.add({
          id: String(n),
          at: new Date(START).toISOString(),
          resource: "cpu",
          title: "CPU",
          message: "Busy",
          evidence: { points: "a".repeat(46000) },
        });
        expect((yield* incidents.list())[0]?.id).toBe(String(n));
      }).pipe(Effect.provide(makeResourceIncidentsLive(directory)));
      const content = yield* fs.readFileString(file);
      if (previous !== content) written += Buffer.byteLength(content);
      previous = content;
      expect(Buffer.byteLength(content)).toBeLessThanOrEqual(1024 * 1024);
    }
    expect(written).toBeGreaterThan(1024 * 1024);
    expect(written).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(Number(JSON.parse(previous).written)).toBe(written);
  }).pipe(Effect.provide(platform)),
);

it.effect("limits what a browser can write, apart from what a desktop window can", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      const connections = yield* ClientConnections;
      const reports = yield* ClientReports;
      const report: ClientReport = { kind: "error", error: { type: "TypeError" }, agoMs: 0 };
      const browser = connections.socket();
      yield* reports.record(browser, report).pipe(Effect.repeat({ times: 499 }));
      // A new connection does not get a new allowance.
      yield* reports.record(connections.socket(), report);
      expect((yield* writtenPage({ operation: "Window error" }, 20)).total).toBe(20);
      yield* reports.record(connections.desktop(1), report);
      const { total, entries } = yield* writtenPage({ operation: "Window error" }, 21);
      expect(total).toBe(21);
      expect(entries[0]!.summary).toContain("Window error TypeError source=desktop");
      yield* reports.record(connections.desktop(1), {
        ...report,
        kind: "widget",
        artifactId: "drawing",
        phase: "downloading",
      });
      const [widget] = (yield* writtenPage({ operation: "Widget stopped" })).entries;
      expect(widget!.summary).toContain("artifactId=drawing");
      expect(widget!.summary).toContain("phase=downloading");
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it("accepts only fixed forms from a browser", () => {
  const accepts = Schema.is(ClientReport);
  const valid = { kind: "request", error: { type: "ClientError" }, agoMs: 5 };
  expect(accepts({ ...valid, request: "sessionChats.prompt", action: "click button" })).toBe(true);
  for (const change of [
    { error: { type: "Some words from a chat" } },
    { error: { type: "Error", at: ["https://x.test/a.js?token=1:1:1"] } },
    { error: { type: "Error", at: Array.from({ length: 9 }, () => "out/a.js:1:1") } },
    { error: { type: "Error", hint: "x".repeat(61) } },
    { error: { type: "Error", hint: "private words" } },
    { request: "a sentence" },
    { action: "click Buy milk" },
    { sessionId: "a sentence" },
    { partId: "x".repeat(161) },
    { artifactId: "a sentence" },
    { phase: "a sentence" },
    { trace: "../../etc" },
    { started: Array.from({ length: 9 }, () => "a.b") },
    { agoMs: -1 },
  ])
    expect(accepts({ ...valid, ...change })).toBe(false);
});

it.effect("a number that JSON cannot hold does not make the whole trace unreadable", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan({ ratio: 0 / 0, limit: 1 / 0, attempts: 3 }).pipe(
        Effect.andThen(fail("Things.write")),
        Effect.andThen(Effect.die(new Error("broken"))),
        Effect.withSpan("Things.save"),
        Effect.exit,
      );
      yield* savedCount(directory, 1);
      const [saved] = yield* (yield* OperationTraces).saved(0);
      expect(saved).toMatchObject({ operation: "Things.save", fields: { attempts: 3 } });
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("logs a saved trace that it cannot read", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const id = "20261226T095900000Z-1a2b3c4d-9f3e";
    yield* fs.makeDirectory(path.join(directory, "traces"));
    yield* fs.writeFileString(path.join(directory, "traces", `${id}.json`), "{}");
    yield* Effect.gen(function* () {
      expect(yield* (yield* OperationTraces).saved(0)).toEqual([]);
      const { entries } = yield* writtenPage({ kinds: ["log"] });
      expect(entries[0]!.summary).toMatch(
        new RegExp(`Could not read a saved trace SchemaError .*savedTrace=${id}`),
      );
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);

it.effect("leaves out the quickest operations of a long timeline, not the last ones", () =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    yield* Effect.gen(function* () {
      // test-time: virtual — TestClock advances both span durations before the trace is read.
      const quick = Effect.sleep("3 millis").pipe(Effect.withSpan("Quick.read"));
      yield* Effect.repeat(quick, { times: 199 }).pipe(
        // test-time: virtual — TestClock advances both span durations before the trace is read.
        Effect.andThen(Effect.sleep("40 millis").pipe(Effect.withSpan("Late.step"))),
        Effect.withSpan("Whole.start"),
        Effect.forkChild,
      );
      yield* TestClock.adjust("2 seconds");
      const { entries } = yield* page({ kinds: ["operation"], operation: "Whole.start" });
      expect(yield* searchDiagnostics({ id: entries[0]!.id })).toMatchObject({
        timeline: [
          "+0 ms 640 ms Whole.start",
          "  +600 ms 40 ms Late.step",
          "200 quicker operations left out",
        ],
        ownTime: ["600 ms Quick.read ×200", "40 ms Late.step"],
      });
    }).pipe(Effect.provide(cake(directory)));
  }).pipe(Effect.provide(platform)),
);
