import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * A sleeping Mac, also with its lid closed, wakes for seconds at a time to do its own work. Programs
 * run in such a dark wake, but macOS then leaves out the graphics. It does not in a real wake, also
 * while only the display is off. Undefined if the output does not say it.
 */
export function isFullyAwake(output: string) {
  const capabilities = /^Current System Capabilities are:(.*)$/m.exec(output)?.[1];
  return capabilities?.split(/\s+/).includes("Graphics");
}

/** True where the system cannot say, because work that waits for it would never go on. */
export const isComputerAwake = Effect.fn("ComputerAwake.read")(function* () {
  if (process.platform !== "darwin") return true;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const awake = yield* spawner
    .string(ChildProcess.make("/usr/bin/pmset", ["-g", "systemstate"]))
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.map(isFullyAwake),
      Effect.catch((cause) =>
        Effect.logWarning("Power state unavailable", cause).pipe(Effect.as(undefined)),
      ),
    );
  return awake ?? true;
});
