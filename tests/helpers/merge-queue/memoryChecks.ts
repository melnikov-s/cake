import { Clock, Deferred, Effect, Fiber, SubscriptionRef } from "effect";
import type { MergeCheckProcess } from "../../../src/services/worktrees/MergeCheckProcesses";
import type { Files } from "./memoryRepository";

/** What a command does in a checkout. It fails with any exit code but 0. */
export type CheckProgram = (run: {
  readonly directory: string;
  readonly commit: string;
  /** What the commit has, and what earlier commands made beside it. */
  readonly files: Files;
  /** Cake asks for only what this note names. */
  readonly retry: boolean;
  readonly note: string;
  /** Writes to the log at once. `output` comes when the command ends. */
  readonly print: (text: string) => void;
  /** Writes into its status file, which Cake reads while the command runs. */
  readonly report: (text: string) => Effect.Effect<void>;
}) => Effect.Effect<{
  readonly output?: string | undefined;
  readonly exit?: number;
  /** About how long the computer slept during it, in milliseconds. */
  readonly slept?: number;
  /** What it writes into its failure note. */
  readonly note?: string;
  /** Files that it leaves in the checkout. */
  readonly makes?: Readonly<Record<string, string>>;
}>;

export interface CheckEnd {
  readonly reason: "exit" | "timeout";
  readonly exitCode: number;
  readonly slept: number;
  readonly endedAt: number;
}
interface Check {
  readonly process: MergeCheckProcess;
  readonly fiber: Fiber.Fiber<void>;
  readonly progress: SubscriptionRef.SubscriptionRef<number | "ended">;
  /** The commands after the first that started, by position, with the time. */
  readonly marks: Array<readonly [position: number, at: number]>;
  /** What each command wrote into its status file, by position. */
  readonly reports: Map<number, string>;
  /** Undefined if it ended and nobody knows how. */
  readonly ended: Deferred.Deferred<CheckEnd | undefined>;
  note: string | undefined;
  running: boolean;
}

/**
 * The checks of merge batches as fibers of the test. As the real processes, they go on when the
 * Cake that started them ends, and the next one finds them again.
 */
export function makeMemoryChecks(
  programOf: (command: string) => CheckProgram | undefined,
  /** Runs something that no start of Cake owns. */
  fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>,
) {
  const checks = new Map<string, Check>();
  const logs = new Map<string, string>();
  const append = (log: string, text: string) => logs.set(log, (logs.get(log) ?? "") + text);
  const find = ({ directory }: MergeCheckProcess) => checks.get(directory);
  /** Ends it at once, and nothing says how. */
  const kill = (process: MergeCheckProcess) =>
    Effect.suspend(() => {
      const check = find(process);
      if (!check?.running) return Effect.void;
      return Fiber.interrupt(check.fiber).pipe(
        Effect.andThen(Deferred.succeed(check.ended, undefined)),
        Effect.andThen(SubscriptionRef.set(check.progress, "ended")),
        Effect.andThen(
          Effect.sync(() => {
            check.running = false;
          }),
        ),
      );
    });
  return {
    logs: logs as ReadonlyMap<string, string>,
    find,
    kill,
    isRunning: (process: MergeCheckProcess) => find(process)?.running === true,
    /** Folders of the checks that run. */
    running: () => [...checks].filter(([, check]) => check.running).map(([directory]) => directory),
    writeLog: append,
    start: Effect.fn("MemoryChecks.start")(function* <E>(request: {
      readonly directory: string;
      readonly commit: string;
      readonly files: () => Files;
      readonly make: (files: Readonly<Record<string, string>>) => void;
      readonly commands: ReadonlyArray<string>;
      readonly logs: readonly [string, ...string[]];
      readonly timeoutSeconds: number;
      readonly note: string | undefined;
      readonly retry: boolean;
      readonly save: (process: MergeCheckProcess) => Effect.Effect<void, E>;
    }) {
      const startedAt = yield* Clock.currentTimeMillis;
      const process: MergeCheckProcess = {
        pid: 1_000 + checks.size,
        startedAt,
        directory: `/checks/${crypto.randomUUID()}`,
        logPath: request.logs[0],
        stepLogs: request.logs,
      };
      for (const log of request.logs) append(log, "");
      yield* request.save(process);
      const ended = Deferred.makeUnsafe<CheckEnd | undefined>();
      const marks: Check["marks"] = [];
      const progress = yield* SubscriptionRef.make<number | "ended">(0);
      let slept = 0;
      const run = Effect.gen(function* () {
        for (const [position, command] of request.commands.entries()) {
          if (position > 0) {
            marks.push([position, yield* Clock.currentTimeMillis]);
            yield* SubscriptionRef.set(progress, position);
          }
          const program = programOf(command);
          if (!program) return yield* Effect.die(`The test has no program for: ${command}`);
          const log = request.logs[position] ?? request.logs[0];
          const result = yield* program({
            directory: request.directory,
            commit: request.commit,
            files: request.files(),
            retry: request.retry,
            note: check.note ?? "",
            print: (text) => append(log, text),
            report: (text) => {
              check.reports.set(position, text);
              return SubscriptionRef.set(progress, position);
            },
          });
          append(log, result.output ?? "");
          slept += result.slept ?? 0;
          if (result.note !== undefined && check.note !== undefined) check.note = result.note;
          if (result.makes) request.make(result.makes);
          if (result.exit) return result.exit;
        }
        return 0;
      });
      const life = run.pipe(
        Effect.timeoutOption(request.timeoutSeconds * 1_000),
        Effect.flatMap((exit) =>
          Effect.map(Clock.currentTimeMillis, (endedAt): CheckEnd => {
            if (exit._tag === "None") return { reason: "timeout", exitCode: 0, slept, endedAt };
            return { reason: "exit", exitCode: exit.value, slept, endedAt };
          }),
        ),
        Effect.exit,
        Effect.tap((exit) =>
          Effect.sync(() => {
            check.running = false;
          }).pipe(
            Effect.andThen(
              exit._tag === "Success"
                ? Deferred.succeed(ended, exit.value)
                : Deferred.failCause(ended, exit.cause),
            ),
          ),
        ),
        Effect.andThen(SubscriptionRef.set(progress, "ended")),
      );
      const check: Check = {
        process,
        marks,
        reports: new Map(),
        progress,
        ended,
        note: request.note,
        running: true,
        // The first command starts once this returns, so `check` is there.
        fiber: fork(Effect.andThen(Effect.yieldNow, life)),
      };
      checks.set(process.directory, check);
      return check;
    }),
  };
}
export type MemoryChecks = ReturnType<typeof makeMemoryChecks>;
