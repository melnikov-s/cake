import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** A process number is reused; together with its start time it names one process. */
export interface ProcessIdentity {
  readonly pid: number;
  readonly parentPid: number;
  readonly startedAt: number;
  readonly memoryBytes: number;
}

/** Linux derives start times from a clock that is adjusted, so they can differ by a second. */
const SAME_START_MS = 2_000;
export const isSameProcess = (
  saved: Pick<ProcessIdentity, "pid" | "startedAt">,
  { pid, startedAt }: ProcessIdentity,
) => saved.pid === pid && Math.abs(saved.startedAt - startedAt) <= SAME_START_MS;

/** `ps` prints a start time in the C locale's fixed form, here in UTC. */
export function parseProcesses(output: string): readonly ProcessIdentity[] {
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*\S)\s*$/.exec(line);
    if (!match) return [];
    const [, pid, parentPid, kilobytes, state = "", started] = match;
    const startedAt = Date.parse(`${started} UTC`);
    // A zombie has ended; only its entry waits for the parent.
    if (state.startsWith("Z") || Number.isNaN(startedAt)) return [];
    return [
      {
        pid: Number(pid),
        parentPid: Number(parentPid),
        startedAt,
        memoryBytes: Number(kilobytes) * 1_024,
      },
    ];
  });
}

/**
 * Which of the given processes run, or undefined where the system cannot say. Asks only for
 * numbers and times of processes that the caller names: no names, paths or command lines.
 */
export const readProcesses = Effect.fn("ProcessIdentity.read")(function* (pids: readonly number[]) {
  if (process.platform === "win32") return undefined;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(
      ChildProcess.make("ps", ["-o", "pid=,ppid=,rss=,stat=,lstart=", "-p", pids.join(",")], {
        env: { LC_ALL: "C", TZ: "UTC" },
        extendEnv: true,
      }),
    )
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.map(parseProcesses),
      Effect.catch((cause) =>
        Effect.logDebug("Process list unavailable", cause).pipe(Effect.as(undefined)),
      ),
    );
});
