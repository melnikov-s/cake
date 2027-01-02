import { Context, Schema, type Effect } from "effect";

/** Everything another run of Cake needs to find a check again. */
export const MergeCheckProcess = Schema.Struct({
  /** Leads the process group of everything that the check started. */
  pid: Schema.Int,
  /** A number is reused. Together with this it names one process. */
  startedAt: Schema.Number,
  /** Only this run writes here: its steps, whether the computer slept, and how it ended. */
  directory: Schema.String,
  /** The output of its first command, and of every other one without a log of its own. */
  logPath: Schema.String,
  /** Where each command writes, by its position. Older versions had one log for all. */
  stepLogs: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface MergeCheckProcess extends Schema.Schema.Type<typeof MergeCheckProcess> {}

export interface MergeCheckEnd {
  readonly reason: "exit" | "timeout";
  readonly exitCode: number;
  /** About how long the computer slept while it ran, in milliseconds. 0 if it did not. */
  readonly slept: number;
  readonly endedAt: number;
}

export class MergeCheckStartError extends Schema.TaggedError<MergeCheckStartError>()(
  "MergeCheckStartError",
  { message: Schema.String },
) {}

/** Batches that the history still has, newest first. */
export type LoggedBatches = ReadonlyArray<{ readonly id: string; readonly ended: boolean }>;

/** Runs when Cake cannot tell whether what runs in this process group belongs to the check. */
export type WhenUncertain = (processGroup: number) => Effect.Effect<void>;

/**
 * Runs the checks of merge batches so that they go on when Cake ends, and finds them again. Only
 * for the merge queue: what sessions and worktree setup run ends with Cake.
 */
export class MergeCheckProcesses extends Context.Service<
  MergeCheckProcesses,
  {
    /** Where a run writes, one log for each of its commands. */
    readonly logPaths: (
      batchId: string,
      runId: string,
      commands: number,
    ) => readonly [string, ...string[]];
    /**
     * Deletes the logs of all other batches, and the oldest ones when they take too much space.
     * `batches` is read after looking which logs exist, so a batch that starts meanwhile keeps its own.
     */
    readonly keepLogs: (batches: Effect.Effect<LoggedBatches>) => Effect.Effect<void>;
    /** The script starts only after `save` succeeded, so none ever runs that Cake does not know. */
    readonly start: (request: {
      readonly script: string;
      readonly workingDirectory: string;
      /** Exists, and belongs to this run alone. */
      readonly directory: string;
      /** From `logPaths`. The script starts with the first one. */
      readonly logs: readonly [string, ...string[]];
      /** Counts only the time that the computer is awake. */
      readonly timeoutSeconds: number;
      /** Added to Cake's own environment. */
      readonly environment: Readonly<Record<string, string>>;
      readonly save: (
        process: MergeCheckProcess,
      ) => Effect.Effect<void, { readonly message: string }>;
    }) => Effect.Effect<MergeCheckProcess, MergeCheckStartError>;
    /**
     * Waits until nothing of it runs any more. Undefined if nothing certain says how it ended.
     * Interrupting this leaves the check running.
     */
    readonly awaitEnd: (
      process: MergeCheckProcess,
      whenUncertain: WhenUncertain,
    ) => Effect.Effect<MergeCheckEnd | undefined>;
    /** Ends it and everything it started, unless it cannot be identified. Then this waits. */
    readonly stop: (
      process: MergeCheckProcess,
      whenUncertain: WhenUncertain,
    ) => Effect.Effect<void>;
    /** False while the computer sleeps and only wakes for moments, in which a check gets nowhere. */
    readonly isComputerAwake: Effect.Effect<boolean>;
  }
>()("cake/services/worktrees/MergeCheckProcesses") {}
