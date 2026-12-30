import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber, Schedule } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { it } from "@effect/vitest";
import { afterEach, beforeEach, expect } from "vitest";
import { CheckRunner } from "../../../../src/services/triggers/CheckRunner";

let directory = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cake-check-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const run = (script: string) =>
  Effect.flatMap(CheckRunner, (runner) => runner.run({ script, directory }));
const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** The process that the script left in the background, once it wrote its ID. */
const background = Effect.tryPromise(async () => {
  const pid = Number(await readFile(join(directory, "pid"), "utf8"));
  if (!pid) throw new Error("Not written yet");
  return pid;
  // test-time: process — Observe termination and output of a real spawned check process.
}).pipe(Effect.retry(Schedule.spaced("10 millis")), Effect.timeout("5 seconds"));
/** A killed process still has its ID until the system has cleaned it up. `leaves` runs far longer. */
const ended = (pid: number) =>
  Effect.sync(() => !isRunning(pid)).pipe(
    // test-time: process — Observe termination and output of a real spawned check process.
    Effect.repeat({ until: (gone) => gone, schedule: Schedule.spaced("10 millis") }),
    Effect.timeout("5 seconds"),
  );
const leaves = "sleep 300 & echo $! > pid";

it.live("tells output, no output and a failure apart", () =>
  Effect.gen(function* () {
    expect(yield* run("pwd; echo problem >&2")).toMatchObject({ status: "output" });
    expect(yield* run("echo problem >&2")).toEqual({ status: "quiet" });
    expect(yield* run("echo found; echo no access >&2; exit 3")).toEqual({
      status: "failed",
      message: "no access",
    });
    expect(yield* run("exit 3")).toEqual({ status: "failed", message: "Ended with exit code 3" });
  }).pipe(Effect.provide(CheckRunner.layer)),
);

it.live("keeps only the start of a long output, and lets the script end", () =>
  Effect.gen(function* () {
    const result = yield* run("yes abcdefg | head -c 3000000");
    expect(result.status === "output" && result.output.length).toBe(8_001);
  }).pipe(Effect.provide(CheckRunner.layer)),
);

it.live("ends what a finished script left running", () =>
  Effect.gen(function* () {
    expect(yield* run(`${leaves}; echo done`)).toEqual({ status: "output", output: "done" });
    yield* ended(yield* background);
  }).pipe(Effect.provide(CheckRunner.layer)),
);

it.live("ends everything when it is canceled, also what ignores a polite request", () =>
  Effect.gen(function* () {
    const running = yield* run(`trap '' TERM; ${leaves}; wait`).pipe(Effect.forkChild);
    const pid = yield* background;
    expect(isRunning(pid)).toBe(true);
    yield* Fiber.interrupt(running);
    yield* ended(pid);
  }).pipe(Effect.provide(CheckRunner.layer)),
);

it.effect("stops a script after a minute", () =>
  Effect.gen(function* () {
    const running = yield* run(`${leaves}; wait`).pipe(Effect.forkChild);
    const pid = yield* background.pipe(TestClock.withLive);
    yield* TestClock.adjust("60 seconds");
    expect(yield* Fiber.join(running)).toMatchObject({ status: "failed" });
    yield* ended(pid).pipe(TestClock.withLive);
  }).pipe(Effect.provide(CheckRunner.layer)),
);
