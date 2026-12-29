import { constants } from "node:os";
import { Clock, DateTime, Duration, Effect, FileSystem, Layer, Option, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { readLogTail, withoutSqliteWarning } from "./log-tail";
import {
  WorktreeCommandError,
  WorktreeCommands,
  type WorktreeCommandRequest,
} from "./WorktreeCommands";

/** Far more than the message shows, because warnings that it leaves out can fill the end. */
const TAIL_BYTES = 64 * 1_024;
const MESSAGE_TAIL_CHARACTERS = 2_000;
/** A shell reports a program that signal N ended as 128 + N. */
const endedBySignal = (exitCode: number) => exitCode > 128 && exitCode <= 128 + 64;
const signalName = (exitCode: number) =>
  Object.entries(constants.signals).find(([, number]) => number === exitCode - 128)?.[0];

const AWAKE_STEP_MS = 5_000;
/**
 * Follows how long the computer is awake. The clock and the timers of a process on macOS also count
 * the time asleep, so one long timer would end during it. Of many short ones, only the one under
 * way does, and it ends much too late.
 */
const watchAwake = Effect.fn("WorktreeCommands.watchAwake")(function* () {
  const clock = yield* Clock.clockWith(Effect.succeed);
  let slept = 0;
  let looked = clock.monotonicTimeNanosUnsafe();
  const look = () => {
    const now = clock.monotonicTimeNanosUnsafe();
    const passed = Number((now - looked) / 1_000_000n);
    // The step under way was awake for up to its own length.
    if (passed >= AWAKE_STEP_MS * 2) slept += passed - AWAKE_STEP_MS;
    looked = now;
  };
  return {
    /** Waits until the computer was awake for this long. */
    sleep: Effect.fn("WorktreeCommands.sleepWhileAwake")(function* (duration: Duration.Input) {
      for (let left = Duration.toMillis(duration); left > 0; left -= AWAKE_STEP_MS) {
        yield* Effect.sleep(Math.min(left, AWAKE_STEP_MS));
        look();
      }
    }),
    /** About how long the computer slept while `sleep` ran. The last step can be unfinished. */
    slept: () => {
      look();
      return slept;
    },
  };
});

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const logFileName = (name: string) => `${name.replace(/[^A-Za-z0-9._-]+/g, "-") || "worktree"}.log`;

/** Real `/bin/sh` runner. Logs live in `logDirectory`, one appended file per worktree name. */
export const makeWorktreeCommandsLive = (
  logDirectory: string,
): Layer.Layer<
  WorktreeCommands,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  Layer.effect(
    WorktreeCommands,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = Effect.fn("WorktreeCommands.run")(function* (request: WorktreeCommandRequest) {
        const logPath = path.join(logDirectory, logFileName(request.logName));
        const fail = (reason: WorktreeCommandError["reason"], summary: string, slept?: number) =>
          Effect.gen(function* () {
            const output = yield* readLogTail(fileSystem, logPath, TAIL_BYTES).pipe(
              Effect.map(({ text }) =>
                withoutSqliteWarning(text).trim().slice(-MESSAGE_TAIL_CHARACTERS),
              ),
              Effect.orElseSucceed(() => ""),
            );
            return yield* new WorktreeCommandError({
              label: request.label,
              reason,
              ...(slept === undefined ? null : { slept }),
              logPath,
              message: [
                `The worktree ${request.label} command ${summary}.`,
                output && `Last output:\n${output}`,
                `Full log: ${logPath}`,
              ]
                .filter(Boolean)
                .join("\n"),
            });
          });
        const note = (line: string) =>
          fileSystem
            .writeFileString(logPath, `${line}\n`, { flag: "a" })
            .pipe(Effect.orElseSucceed(() => undefined));
        yield* fileSystem
          .makeDirectory(logDirectory, { recursive: true })
          .pipe(Effect.catch((cause) => fail("start", `could not start: ${messageOf(cause)}`)));
        yield* note(
          `\n# ${DateTime.formatIso(yield* DateTime.now)} ${request.label} in ${request.workingDirectory}`,
        );
        yield* request.onStart?.(logPath) ?? Effect.void;
        // The shell redirects its own output into the log, so no pipe can fill and stall the
        // script, and stdin is /dev/null so a prompting tool fails instead of waiting forever.
        const script = [
          `exec >>${shellQuote(logPath)} 2>&1`,
          ...(request.processVariable ? [`export ${request.processVariable}=$$`] : []),
          "set -e",
          request.script,
        ].join("\n");
        const awake = yield* watchAwake();
        /** A sleep makes tests and connections time out, so it can be the cause of any failure. */
        const failed = (reason: WorktreeCommandError["reason"], summary: string) =>
          Effect.suspend(() => {
            const slept = request.timeout === undefined ? 0 : awake.slept();
            return slept
              ? fail("sleep", `${summary}, and the computer slept while it ran`, slept)
              : fail(reason, summary);
          });
        const exit = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make("/bin/sh", ["-c", script], {
                cwd: request.workingDirectory,
                ...(request.environment
                  ? { env: { ...request.environment }, extendEnv: true }
                  : null),
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
                forceKillAfter: "5 seconds",
              }),
            );
            // The script started, so without an exit code a signal ended the shell itself.
            const exitCode = handle.exitCode.pipe(
              Effect.catch((error) => {
                const { cause } = error.reason;
                const signal = /signal: '(SIG\w+)'/.exec(messageOf(cause))?.[1];
                return failed(
                  "crash",
                  signal ? `was ended by ${signal}` : `crashed: ${messageOf(error)}`,
                );
              }),
            );
            // Closing this scope on timeout terminates the script's whole process group.
            return request.timeout === undefined
              ? Option.some(yield* exitCode)
              : yield* Effect.raceFirst(
                  exitCode.pipe(Effect.map(Option.some)),
                  awake.sleep(request.timeout).pipe(Effect.as(Option.none<number>())),
                );
          }),
        ).pipe(
          Effect.catch((cause) =>
            cause instanceof WorktreeCommandError
              ? Effect.fail(cause)
              : fail("start", `could not run to completion: ${messageOf(cause)}`),
          ),
        );
        if (Option.isNone(exit)) {
          yield* note(`# ${request.label} timed out`);
          return yield* failed("timeout", "timed out and was stopped");
        }
        yield* note(`# ${request.label} exited with ${exit.value}`);
        if (endedBySignal(exit.value))
          return yield* failed(
            "crash",
            `crashed with exit code ${[exit.value, signalName(exit.value)].filter(Boolean).join(", ")}`,
          );
        if (exit.value !== 0) return yield* failed("exit", `failed with exit code ${exit.value}`);
        return logPath;
      });

      return WorktreeCommands.of({ run });
    }),
  );
