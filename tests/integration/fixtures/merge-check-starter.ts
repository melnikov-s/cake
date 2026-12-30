import { Effect, Layer } from "effect";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import { MergeCheckProcesses } from "../../../src/services/worktrees/MergeCheckProcesses";
import { makeMergeCheckProcessesLive } from "../../../src/services/worktrees/MergeCheckProcessesLive";

/** A process that starts one check and prints what it saves. Then it ends, or waits to be killed. */
const [, , how, directory = "", script = ""] = process.argv;
// The check does not keep this process running.
// test-time: process — The disposable starter stays alive until Cake stops it.
if (how !== "exits") setInterval(() => {}, 60_000);

await Effect.runPromise(
  Effect.gen(function* () {
    const checks = yield* MergeCheckProcesses;
    yield* checks.start({
      script,
      workingDirectory: directory,
      directory,
      logs: [`${directory}/logs/check.log`],
      timeoutSeconds: 60,
      environment: {},
      save: (check) =>
        Effect.gen(function* () {
          console.log(JSON.stringify(check));
          if (how === "killed-before-start") return yield* Effect.never;
        }),
    });
    console.log("started");
    if (how !== "exits") return yield* Effect.never;
  }).pipe(
    Effect.provide(
      makeMergeCheckProcessesLive(`${directory}/logs`).pipe(Layer.provide(BootstrapLive)),
    ),
  ),
);
