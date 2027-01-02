import { uptime } from "node:os";
import { Effect, FileSystem, Layer, Path, Schedule, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { isSameProcess, readProcesses } from "../diagnostics/process-identity";
import { isComputerAwake } from "./computer-awake";
import {
  MergeCheckProcesses,
  MergeCheckStartError,
  type MergeCheckEnd,
  type MergeCheckProcess,
  type WhenUncertain,
} from "./MergeCheckProcesses";
import { superviseCheck } from "./merge-check-supervisor";

/** The supervisor needs up to 5 seconds to end what ignores the first signal. */
const STOP_GRACE = "8 seconds";
const LOOK_MS = 250;
/** Asking the system who a process is starts a program, so most looks only ask whether it runs. */
const LOOKS_PER_IDENTIFICATION = 40;
/** If only its leader was killed, the time limit of a check ends the rest within 10 seconds. */
const LOOKS_BEFORE_UNCERTAIN = 12;

/** Enough for the logs of all remembered batches of an ordinary project. */
const KEPT_LOG_BYTES = 1_024 ** 3;

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Signal 0 only asks. "refused" is somebody else's process, or on macOS a group of zombies. */
const signal = (pid: number, name: NodeJS.Signals | 0) =>
  Effect.sync(() => {
    try {
      process.kill(pid, name);
      return "sent" as const;
    } catch (cause) {
      return cause instanceof Error && "code" in cause && cause.code === "EPERM"
        ? ("refused" as const)
        : ("nobody" as const);
    }
  });

export const makeMergeCheckProcessesLive = (
  logDirectory: string,
  keptLogBytes: number = KEPT_LOG_BYTES,
) =>
  Layer.effect(
    MergeCheckProcesses,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const read = (...pids: number[]) =>
        readProcesses(pids).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );

      const batchLogs = path.join(logDirectory, "merge-batches");
      const logPaths: MergeCheckProcesses["Service"]["logPaths"] = (batchId, runId, commands) => {
        const at = (position: number) => path.join(batchLogs, batchId, `${runId}-${position}.log`);
        return [at(1), ...Array.from({ length: commands - 1 }, (_, index) => at(index + 2))];
      };
      const keepLogs: MergeCheckProcesses["Service"]["keepLogs"] = Effect.fn(
        "MergeCheckProcesses.keepLogs",
      )(
        function* (batches) {
          if (!(yield* fileSystem.exists(batchLogs))) return;
          const folders = yield* fileSystem.readDirectory(batchLogs);
          const known = yield* batches;
          const kept = new Set<string>();
          let bytes = 0;
          for (const { id, ended } of known) {
            if (!folders.includes(id)) continue;
            for (const name of yield* fileSystem.readDirectory(path.join(batchLogs, id)))
              bytes += Number((yield* fileSystem.stat(path.join(batchLogs, id, name))).size);
            if (!ended || !kept.size || bytes <= keptLogBytes) kept.add(id);
          }
          for (const folder of folders)
            if (!kept.has(folder))
              yield* fileSystem.remove(path.join(batchLogs, folder), { recursive: true });
        },
        Effect.ignore({ log: "Warn" }),
      );

      const start: MergeCheckProcesses["Service"]["start"] = Effect.fn("MergeCheckProcesses.start")(
        function* ({
          script,
          workingDirectory,
          directory,
          logs,
          timeoutSeconds,
          environment,
          save,
        }) {
          const [logPath] = logs;
          return yield* Effect.gen(function* () {
            yield* fileSystem.makeDirectory(path.dirname(logPath), { recursive: true });
            // They exist from the start, so a command that prints nothing has an empty one.
            for (const log of logs) yield* fileSystem.writeFileString(log, "", { flag: "a" });
            const handle = yield* spawner.spawn(
              ChildProcess.make(
                "/bin/sh",
                [
                  "-c",
                  superviseCheck,
                  "cake-merge-check",
                  directory,
                  logPath,
                  String(timeoutSeconds),
                  script,
                ],
                {
                  cwd: workingDirectory,
                  env: { ...environment },
                  extendEnv: true,
                  stdin: "pipe",
                  stdout: "ignore",
                  stderr: "ignore",
                },
              ),
            );
            // From here on, closing the scope no longer ends it.
            yield* Effect.asVoid(handle.unref);
            return yield* Effect.gen(function* () {
              const pid = Number(handle.pid);
              const identity = (yield* read(pid))?.find((entry) => entry.pid === pid);
              if (!identity)
                return yield* new MergeCheckStartError({
                  message: "the system does not say when it started",
                });
              const { startedAt } = identity;
              const check = { pid, startedAt, directory, logPath, stepLogs: logs };
              yield* save(check);
              yield* Stream.run(Stream.make(new TextEncoder().encode("start\n")), handle.stdin);
              return check;
            }).pipe(
              Effect.onError(() => Effect.ignore(handle.kill({ forceKillAfter: "8 seconds" }))),
            );
          }).pipe(
            Effect.scoped,
            Effect.mapError((cause) => new MergeCheckStartError({ message: messageOf(cause) })),
          );
        },
      );

      /**
       * `leaderless`: the process has ended, but something runs in a group with its number. That is
       * what a killed check left behind, or belongs to an unrelated process that had the number later.
       */
      const look = Effect.fn("MergeCheckProcesses.look")(function* (
        check: MergeCheckProcess,
        identify: boolean,
      ) {
        if ((yield* signal(check.pid, 0)) === "nobody")
          return (yield* signal(-check.pid, 0)) === "sent" ? "leaderless" : "gone";
        if (!identify) return "running";
        const found = yield* read(check.pid, process.pid);
        // Without this Cake in it, the answer does not show that the check is gone.
        if (!found?.some(({ pid }) => pid === process.pid)) return "unknown";
        return found.some((entry) => isSameProcess(check, entry)) ? "running" : "gone";
      });

      const readEnd = Effect.fn("MergeCheckProcesses.readEnd")(function* (
        check: MergeCheckProcess,
      ): Effect.fn.Return<MergeCheckEnd | undefined> {
        const text = yield* fileSystem
          .readFileString(path.join(check.directory, "end"))
          .pipe(Effect.orElseSucceed(() => ""));
        const match = /^(exit|timeout) (\d+) (\d+) (\d+)\n$/.exec(text);
        return match
          ? {
              reason: match[1] === "timeout" ? "timeout" : "exit",
              exitCode: Number(match[2]),
              slept: Number(match[3]) * 1_000,
              endedAt: Number(match[4]) * 1_000,
            }
          : undefined;
      });

      const awaitEnd = Effect.fn("MergeCheckProcesses.awaitEnd")(function* (
        check: MergeCheckProcess,
        whenUncertain: WhenUncertain,
      ) {
        let identified = false;
        let told = false;
        for (let round = 0; ; round += 1) {
          const identify = !identified || round % LOOKS_PER_IDENTIFICATION === 0;
          const state = yield* look(check, identify);
          if (state === "gone") break;
          if (state === "running") identified = true;
          if (state === "leaderless") {
            // This Cake just saw its leader, so the number cannot belong to anyone else yet.
            if (identified) yield* signal(-check.pid, "SIGKILL");
            else if (yield* readEnd(check)) break;
            else if (!told && round >= LOOKS_BEFORE_UNCERTAIN) {
              told = true;
              yield* whenUncertain(check.pid);
            }
          }
          yield* Effect.sleep(identified ? LOOK_MS : 1_000);
        }
        const end = yield* readEnd(check);
        // A shutdown ends the programs of a check one by one, which looks like a failed check.
        const restarted = end && !identified && Date.now() - uptime() * 1_000 > end.endedAt;
        return restarted ? undefined : end;
      });

      const stop = Effect.fn("MergeCheckProcesses.stop")(function* (
        check: MergeCheckProcess,
        whenUncertain: WhenUncertain,
      ) {
        const state = yield* look(check, true).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            while: (found) => found === "unknown",
          }),
        );
        if (state === "running") {
          // Its supervisor then ends whatever ignores this, also if Cake closes meanwhile.
          yield* signal(-check.pid, "SIGTERM");
          yield* awaitEnd(check, whenUncertain).pipe(Effect.timeoutOption(STOP_GRACE));
          if ((yield* look(check, true)) === "running") yield* signal(-check.pid, "SIGKILL");
        }
        yield* awaitEnd(check, whenUncertain);
      });

      return MergeCheckProcesses.of({
        logPaths,
        keepLogs,
        start,
        awaitEnd,
        stop,
        isComputerAwake: isComputerAwake().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      });
    }),
  );
