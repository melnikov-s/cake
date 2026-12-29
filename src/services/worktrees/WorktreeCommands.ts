import { Context, Schema, type Duration, type Effect } from "effect";

/** One configured lifecycle script run by the worktree engine. */
export interface WorktreeCommandRequest {
  /** Short label such as `create`, `setup`, `remove` or `check`, used in logs and errors. */
  readonly label: string;
  readonly script: string;
  readonly workingDirectory: string;
  /** Output is appended to one log per worktree name. */
  readonly logName: string;
  /** Added to Cake's own environment. */
  readonly environment?: Readonly<Record<string, string>>;
  /** An environment variable that gets the process ID of the script. */
  readonly processVariable?: string;
  /** Counts only the time that the computer is awake. */
  readonly timeout?: Duration.Input;
  /** Runs before the script starts, with the path of its log. */
  readonly onStart?: (logPath: string) => Effect.Effect<void>;
}

export class WorktreeCommandError extends Schema.TaggedError<WorktreeCommandError>()(
  "WorktreeCommandError",
  {
    label: Schema.String,
    /**
     * `crash`: a signal ended the script or the program that decided its exit status.
     * `sleep`: a command with a timeout failed in any of these ways, and the computer slept while
     * it ran.
     */
    reason: Schema.Literals(["exit", "crash", "timeout", "sleep", "start"]),
    /** About how long the computer slept, in milliseconds. With reason `sleep` only. */
    slept: Schema.optionalKey(Schema.Number),
    logPath: Schema.String,
    message: Schema.String,
  },
) {}

/**
 * Runs project-configured worktree scripts with `/bin/sh -c` (not a login shell, so Cake's own
 * `PATH` resolves `git` and other tools), stdin closed, combined output appended to a log file,
 * a checked exit status and an optional timeout that terminates the script's process group.
 */
export class WorktreeCommands extends Context.Service<
  WorktreeCommands,
  {
    /** Returns the path of the log. */
    readonly run: (request: WorktreeCommandRequest) => Effect.Effect<string, WorktreeCommandError>;
  }
>()("cake/services/worktrees/WorktreeCommands") {}
