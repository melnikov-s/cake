import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Schedule } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import { makeDiagnosticsLive } from "../../../src/services/diagnostics/DiagnosticsLive";
import { diskWriteLedger } from "../../../src/services/diagnostics/disk-write-ledger";
import { atomicWriteFile } from "../../../src/services/storage/internal/atomicFile";
import { largeFamilyDocument } from "../../fixtures/large-profile";
import { overBudget, writesBetween } from "../../helpers/disk-write-budget";

/** The real backend with a large profile, left alone for five minutes of its own time. */
const idleBackend = Effect.fn("test.idleBackend")(function* (
  noise?: (state: string) => Effect.Effect<void, never, FileSystem.FileSystem | Path.Path>,
) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "cake-disk-write-budget-" });
  const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
  yield* Effect.promise(async () => {
    await mkdir(paths.state, { recursive: true });
    await writeFile(paths.sessionFamilies, largeFamilyDocument());
  });
  const backend = makeBackendLive({ paths, homeDirectory: home, builtinIntegrations: [] }, () =>
    noise
      ? Layer.effectDiscard(noise(paths.state).pipe(Effect.forkScoped)).pipe(
          Layer.provide(BootstrapLive),
        )
      : Layer.empty,
  );
  // This clock runs 200 times faster than real file access, so every duration would look slow.
  const diagnostics = makeDiagnosticsLive(paths.logs, "server", { isLong: () => true }).pipe(
    Layer.provide(BootstrapLive),
  );
  /** Lets every worker that came due finish its file access before the next second. */
  const seconds = (count: number) =>
    TestClock.adjust("1 second").pipe(
      // test-time: measurement — Pace the 200× clock so the sample includes real disk writes from background workers.
      Effect.andThen(Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)))),
      Effect.repeat({ times: count - 1 }),
    );
  /**
   * At this speed a read that takes 5 ms looks like one that takes a second, and is logged as
   * slow. Those lines are not Cake's idle work; any other line is.
   */
  const logged = fs.readFileString(join(paths.logs, "server.log")).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.map(
      (text) =>
        text.split("\n").filter((line) => line && !line.includes('"Slow storage read"')).length,
    ),
  );
  return yield* Effect.gen(function* () {
    yield* seconds(20);
    const before = diskWriteLedger.periods().lastDay;
    const loggedBefore = yield* logged;
    yield* seconds(300);
    const lines = (yield* logged) - loggedBefore;
    return overBudget(
      writesBetween(before, diskWriteLedger.periods().lastDay).map((entry) =>
        entry.file === "logs/server.log"
          ? { ...entry, writes: Math.min(entry.writes, lines) }
          : entry,
      ),
      { bytes: 64_000, writesPerFile: 3 },
      [],
    );
  }).pipe(Effect.provide(backend.pipe(Layer.provideMerge(diagnostics))));
});

it.effect(
  "an idle backend with a large profile writes almost nothing",
  () =>
    Effect.gen(function* () {
      expect(yield* idleBackend()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(BootstrapLive)),
  60_000,
);

it.effect(
  "the check fails and names the file when something rewrites it in a loop",
  () =>
    Effect.gen(function* () {
      const problems = yield* idleBackend((state) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* atomicWriteFile(
            fs,
            path,
            join(state, "noisy.json"),
            "x".repeat(20_000),
            () => undefined,
            // test-time: virtual — TestClock advances the periodic disk sampler.
          ).pipe(Effect.ignore, Effect.repeat(Schedule.spaced("30 seconds")));
        }),
      );
      expect(problems).toEqual([
        expect.stringMatching(/^\d+ bytes written, budget 64000, most by state\/noisy\.json$/),
        expect.stringMatching(/^state\/noisy\.json written \d+ times, budget 3$/),
      ]);
    }).pipe(Effect.scoped, Effect.provide(BootstrapLive)),
  60_000,
);
