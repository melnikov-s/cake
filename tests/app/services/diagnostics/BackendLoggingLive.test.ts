import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Layer, Path, PlatformError, Schema } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { VoiceTraceEvent } from "../../../../src/contracts/speech/voice-trace";
import { makeBackendLoggingLive } from "../../../../src/services/diagnostics/BackendLoggingLive";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const consoleFixture = () => {
  const warnings: unknown[][] = [];
  return {
    warnings,
    target: {
      warn: (...args: unknown[]) => {
        warnings.push(args);
      },
    },
  };
};

it.effect("retains Effect logs and SDK timing warnings and flushes/restores on runtime close", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-backend-logs-" });
    const { target, warnings } = consoleFixture();
    const originalWarn = target.warn;
    const logging = makeBackendLoggingLive(directory, "desktop", { console: target });
    const result = yield* Effect.gen(function* () {
      yield* Effect.logInfo("Backend started");
      yield* Effect.logWarning("Slow workflow session list", { totalMs: 39_000 });
      target.warn("Slow Cake operation", { call: "hashed-call", phasesMs: { execute: 38_000 } });
      target.warn("Slow Cake tool execution", { call: "hashed-call", durationMs: 39_000 });
      target.warn("Unrelated extension console output", "PRIVATE_TOOL_OUTPUT");
      return 42;
    }).pipe(Effect.provide(logging));
    expect(result).toBe(42);
    expect(target.warn).toBe(originalWarn);
    expect(warnings).toHaveLength(3);
    const contents = yield* fs.readFileString(path.join(directory, "desktop.log"));
    const records = contents
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records).toHaveLength(4);
    expect(contents).toContain("Backend started");
    expect(contents).toContain("Slow workflow session list");
    expect(contents).toContain('"totalMs":39000');
    expect(contents).toContain("Slow Cake operation");
    expect(contents).toContain("Slow Cake tool execution");
    expect(contents).toContain("hashed-call");
    expect(contents).not.toContain("PRIVATE_TOOL_OUTPUT");
  }).pipe(Effect.provide(platform)),
);

it.effect("flushes asynchronously while the backend is still running", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-live-log-flush-" });
    const flushed = yield* Deferred.make<void>();
    const { target } = consoleFixture();
    yield* Effect.gen(function* () {
      yield* Effect.logWarning("Visible before shutdown");
      expect(yield* fs.exists(path.join(directory, "desktop.log"))).toBe(false);
      yield* TestClock.adjust("250 millis");
      yield* Deferred.await(flushed);
      expect(yield* fs.readFileString(path.join(directory, "desktop.log"))).toContain(
        "Visible before shutdown",
      );
    }).pipe(
      Effect.provide(makeBackendLoggingLive(directory, "desktop", { console: target })),
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        writeFileString: (file, content, options) =>
          fs
            .writeFileString(file, content, options)
            .pipe(Effect.tap(() => Deferred.succeed(flushed, undefined))),
      }),
    );
  }).pipe(Effect.provide(platform)),
);

it.effect("bounds disk retention by bytes, keeps recent logs, and appends across restarts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-log-rotation-" });
    const { target } = consoleFixture();
    const logging = () =>
      makeBackendLoggingLive(directory, "server", { console: target, maxFileBytes: 512 });
    yield* Effect.forEach(
      Array.from({ length: 20 }, (_, index) => index),
      (index) => Effect.logInfo(`marker-${String(index).padStart(2, "0")}-${"x".repeat(80)}`),
    ).pipe(Effect.provide(logging()));
    const files = yield* fs.readDirectory(directory);
    expect(files.sort()).toEqual(["server.log", "server.log.1", "server.log.2", "server.log.3"]);
    const contents = yield* Effect.forEach(files, (file) =>
      fs.readFileString(path.join(directory, file)),
    );
    for (const content of contents) {
      expect(Buffer.byteLength(content)).toBeLessThanOrEqual(512);
      for (const line of content.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
    }
    expect(contents.join("\n")).toContain("marker-19");
    expect(contents.join("\n")).not.toContain("marker-00");
    yield* Effect.logWarning("after-restart").pipe(Effect.provide(logging()));
    const after = yield* Effect.forEach(files, (file) =>
      fs.readFileString(path.join(directory, file)),
    );
    expect(after.join("\n")).toContain("after-restart");
    expect(after.join("\n")).toContain("marker-19");
    for (const content of after) expect(Buffer.byteLength(content)).toBeLessThanOrEqual(512);
  }).pipe(Effect.provide(platform)),
);

it.effect("keeps what each voice mode reply line says about a reply, but no spoken text", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-voice-reply-log-" });
    const { target } = consoleFixture();
    const reply = Schema.decodeUnknownSync(VoiceTraceEvent)({
      run: "0600482e-bab2-4dad-a107-6937bc62d64b",
      agent: "claude",
      step: "reply",
      reply: "b7c1f0de-52a3-4c0e-9f43-1d2f6a7be901",
      kind: "answer",
      outcome: "partly-spoken",
      reason: "interrupted",
      substituted: true,
      background: true,
      characters: 412,
      phrases: 6,
      played: 2,
      gapInsideMs: 170,
      gapBetweenMs: 320,
      heldMs: 12,
      elapsedMs: 8_300,
    });
    const spoken = "Your password is hunter2";
    yield* Effect.gen(function* () {
      yield* Effect.logInfo("Voice mode", reply);
      yield* Effect.logInfo("Voice mode", {
        step: "reply",
        outcome: "silent",
        agent: spoken,
        reply: spoken,
        kind: spoken,
        reason: spoken,
        text: "hunter2",
      });
      // One word has the shape of a fixed word, but not of an ID.
      yield* Effect.logInfo("Voice mode", { step: "reply", outcome: "spoken", reply: "hunter2" });
    }).pipe(Effect.provide(makeBackendLoggingLive(directory, "desktop", { console: target })));
    const contents = yield* fs.readFileString(path.join(directory, "desktop.log"));
    const records = contents
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).message[1]);
    expect(records).toEqual([
      reply,
      { step: "reply", outcome: "silent" },
      { step: "reply", outcome: "spoken" },
    ]);
    expect(contents).not.toContain("hunter2");
  }).pipe(Effect.provide(platform)),
);

it.effect("omits oversized records instead of exceeding the file limit", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-log-record-limit-" });
    const { target } = consoleFixture();
    yield* Effect.logWarning("PRIVATE_PAYLOAD_".repeat(10_000)).pipe(
      Effect.provide(makeBackendLoggingLive(directory, "desktop", { console: target })),
    );
    const contents = yield* fs.readFileString(path.join(directory, "desktop.log"));
    expect(Buffer.byteLength(contents)).toBeLessThan(1024);
    expect(JSON.parse(contents).message).toContain("size limit exceeded");
    expect(contents).not.toContain("PRIVATE_PAYLOAD");
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "no idle file; collapse noisy dictation and retries without losing a distinct failure",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const file = (yield* Path.Path).join(directory, "desktop.log");
      yield* Effect.gen(function* () {
        yield* TestClock.adjust("1 minute");
        expect(yield* fs.exists(file)).toBe(false);
        for (let index = 0; index < 100; index++) {
          yield* Effect.logInfo("Dictation step", {
            attempt: index.toString(16).padStart(8, "0"),
            step: "listening",
            elapsedMs: index,
          });
          yield* Effect.logInfo("Dictation step", { step: "focus-ignored", field: "PRIVATE" });
          yield* Effect.logWarning("Dictation step", {
            step: "failed",
            stage: "startup",
            code: "engine",
            elapsedMs: index,
          });
        }
        yield* Effect.logWarning("Dictation step", {
          step: "failed",
          stage: "capture",
          code: "audio-backlog",
        });
      }).pipe(Effect.provide(makeBackendLoggingLive(directory, "desktop")));
      const lines = yield* fs.readFileString(file);
      expect(lines.trim().split("\n")).toHaveLength(3);
      expect(lines).not.toMatch(/focus-ignored|PRIVATE/);
      expect(lines).toContain("audio-backlog");
      expect(Buffer.byteLength(lines)).toBeLessThan(1024);
    }).pipe(Effect.provide(platform)),
);

it.effect("keeps every start and end of listening, however close together", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const run = "10000000-0000-4000-8000-000000000001";
    yield* Effect.gen(function* () {
      for (let index = 0; index < 2; index++) {
        yield* Effect.logInfo("Voice mode", { run, step: "started" });
        yield* Effect.logInfo("Voice mode", { run, step: "heard", outcome: "kept" });
        // Noise that was not recognized as words can go on for hours.
        yield* Effect.logInfo("Voice mode", { run, step: "heard", outcome: "empty" });
        yield* Effect.logInfo("Voice mode", { run, step: "ended", reason: "user" });
        yield* Effect.logInfo("Dictation step", { step: "start-requested", reason: "focus" });
        yield* Effect.logInfo("Dictation step", { step: "ended", reason: "muted", peak: 0.2 });
        yield* TestClock.adjust("10 seconds");
      }
    }).pipe(Effect.provide(makeBackendLoggingLive(directory, "desktop")));
    const lines = (yield* fs.readFileString((yield* Path.Path).join(directory, "desktop.log")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).message[1]);
    const round = ["started", "heard kept", "ended", "start-requested", "ended"];
    expect(
      lines
        .filter(({ outcome }) => outcome !== "empty")
        .map(({ step, outcome }) => (outcome ? `${step} ${outcome}` : step)),
    ).toEqual([...round, ...round]);
    expect(lines.filter(({ outcome }) => outcome === "empty")).toHaveLength(1);
    expect(lines.at(-1)).toMatchObject({ reason: "muted", peak: 0.2 });
  }).pipe(Effect.provide(platform)),
);

it.effect("charges the byte quota across restarts and reserves space for lifecycle evidence", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const file = (yield* Path.Path).join(directory, "desktop.log");
    const logging = () => makeBackendLoggingLive(directory, "desktop", { dailyBytes: 2048 });
    const flood = (important: boolean) =>
      Effect.forEach(
        Array.from({ length: 40 }, (_, i) => i),
        (i) => (important ? Effect.logWarning(`Fault ${i}`) : Effect.logInfo(`Routine ${i}`)),
      );
    yield* flood(false).pipe(Effect.provide(logging()));
    expect(Number((yield* fs.stat(file)).size)).toBeLessThanOrEqual(1536);
    yield* Effect.logInfo("Agent process exited", {
      sessionId: "abc",
      pid: 31,
      signal: "SIGTERM",
      stopRequest: "unknown",
    }).pipe(Effect.provide(logging()));
    for (let i = 0; i < 3; i++) yield* flood(true).pipe(Effect.provide(logging()));
    const text = yield* fs.readFileString(file);
    expect(text).toContain("Agent process exited");
    expect(Buffer.byteLength(text)).toBeGreaterThan(1800);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
    expect(yield* fs.readDirectory(directory)).toEqual(["desktop.log"]);
  }).pipe(Effect.provide(platform)),
);

it.effect("does not charge a log file with several days to today, and rolls it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const file = path.join(directory, "desktop.log");
    const now = Date.parse("2026-12-30T07:35:30Z");
    yield* TestClock.setTime(now);
    const line = (at: string) =>
      `${JSON.stringify({ message: ["Old", { note: "x".repeat(400) }], level: "INFO", timestamp: at })}\n`;
    // As a version without daily rolling left it: too large, and last written just now.
    yield* fs.writeFileString(
      file,
      line("2026-12-28T15:42:12.926Z").repeat(8) + line("2026-12-30T07:35:28.683Z"),
    );
    yield* fs.utimes(file, new Date(now), new Date(now));
    yield* Effect.logInfo("After the restart").pipe(
      Effect.provide(makeBackendLoggingLive(directory, "desktop", { dailyBytes: 2048 })),
    );
    expect(yield* fs.readFileString(file)).toContain("After the restart");
    expect(yield* fs.readFileString(`${file}.1`)).toContain("2026-12-30T07:35:28.683Z");
  }).pipe(Effect.provide(platform)),
);

it.effect("keeps each UTC day in its own file with its own allowance", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const file = (yield* Path.Path).join(directory, "desktop.log");
    yield* TestClock.setTime(Date.parse("2026-12-29T23:59:59.900Z"));
    yield* Effect.gen(function* () {
      for (let index = 0; index < 40; index++) yield* Effect.logWarning(`Yesterday ${index}`);
      // Both days are in one batch.
      yield* TestClock.adjust("150 millis");
      yield* Effect.logWarning("Today");
    }).pipe(Effect.provide(makeBackendLoggingLive(directory, "desktop", { dailyBytes: 2048 })));
    const today = yield* fs.readFileString(file);
    expect(today).toContain("Today");
    expect(today).not.toContain("Yesterday");
    const yesterday = yield* fs.readFileString(`${file}.1`);
    expect(yesterday).not.toContain("Today");
    expect(yesterday.match(/"event":"Cake log limit reached"/g)).toHaveLength(1);
    expect(Buffer.byteLength(yesterday)).toBeLessThanOrEqual(2048);
  }).pipe(Effect.provide(platform)),
);

it.effect("unavailable log directories do not prevent the backend from running", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { target, warnings } = consoleFixture();
    const originalWarn = target.warn;
    const failure = PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "BackendLoggingTest",
      method: "makeDirectory",
    });
    const result = yield* Effect.succeed("backend still runs").pipe(
      Effect.provide(makeBackendLoggingLive("/unavailable/logs", "desktop", { console: target })),
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        makeDirectory: () => Effect.fail(failure),
      }),
    );
    expect(result).toBe("backend still runs");
    expect(target.warn).toBe(originalWarn);
    expect(warnings[0]?.[0]).toBe("Cake file logging unavailable; continuing with console logging");
  }).pipe(Effect.provide(platform)),
);

it.effect("write failures warn on the console without failing backend work or recursing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-log-write-failure-" });
    const { target, warnings } = consoleFixture();
    const failure = PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "BackendLoggingTest",
      method: "writeFileString",
    });
    const result = yield* Effect.logInfo("Before failed write").pipe(
      Effect.as(42),
      Effect.provide(makeBackendLoggingLive(directory, "desktop", { console: target })),
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        writeFileString: () => Effect.fail(failure),
      }),
    );
    expect(result).toBe(42);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[0]).toBe("Cake diagnostic log write failed");
  }).pipe(Effect.provide(platform)),
);

it.effect("keeps the verdict, scores and times of every pause in voice mode", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-voice-log-" });
    const { target } = consoleFixture();
    const judged = {
      run: "0600482e-bab2-4dad-a107-6937bc62d64b",
      step: "speech-end",
      outcome: "sent",
      verdict: "finished",
      finished: 92,
      unsure: 6,
      unfinished: 2,
      wordsChanged: true,
      askedMs: 340,
      answeredMs: 480,
      elapsedMs: 1_080,
    };
    const { run, step, outcome, elapsedMs } = judged;
    const failed = { run, step, outcome, elapsedMs, reason: "no-credit" };
    yield* Effect.forEach([judged, judged, failed, failed], (event) =>
      Effect.logInfo("Voice mode", event),
    ).pipe(Effect.provide(makeBackendLoggingLive(directory, "desktop", { console: target })));
    const records = (yield* fs.readFileString(path.join(directory, "desktop.log")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).message[1]);
    expect(records).toEqual([judged, judged, failed, failed]);
  }).pipe(Effect.provide(platform)),
);
