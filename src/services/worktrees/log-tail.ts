import { constants } from "node:os";
import { Effect, Option, type FileSystem } from "effect";

/** The end of a log that something may still write to. Empty if it cannot be read. */
export const readLogTail = Effect.fn("WorktreeLogs.tail")(function* (
  fileSystem: FileSystem.FileSystem,
  path: string,
  bytes: number,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fileSystem.open(path, { flag: "r" });
      const size = (yield* file.stat).size;
      const truncated = size > BigInt(bytes);
      yield* file.seek(truncated ? size - BigInt(bytes) : 0n, "start");
      const text = Option.match(yield* file.readAlloc(bytes), {
        onNone: () => "",
        onSome: (value) => new TextDecoder().decode(value),
      });
      return { text, truncated };
    }),
  );
});

/**
 * Node 24 prints this harmless warning in each process that loads node:sqlite. Only its exact two
 * lines go, so that every other warning and error stays.
 */
export const withoutSqliteWarning = (output: string) =>
  output.replace(
    /\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\r?\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\r?\n/g,
    "",
  );

/** Far more than the message shows, because warnings that it leaves out can fill the end. */
const TAIL_BYTES = 64 * 1_024;
const MESSAGE_TAIL_CHARACTERS = 2_000;
/** What went wrong with a configured command, for whoever has to repair it. */
export const commandFailureMessage = Effect.fn("WorktreeLogs.commandFailureMessage")(function* (
  fileSystem: FileSystem.FileSystem,
  { label, summary, logPath }: Record<"label" | "summary" | "logPath", string>,
) {
  const { text } = yield* readLogTail(fileSystem, logPath, TAIL_BYTES).pipe(
    Effect.orElseSucceed(() => ({ text: "" })),
  );
  const output = withoutSqliteWarning(text).trim().slice(-MESSAGE_TAIL_CHARACTERS);
  return [
    `The worktree ${label} command ${summary}.`,
    output && `Last output:\n${output}`,
    `Full log: ${logPath}`,
  ]
    .filter(Boolean)
    .join("\n");
});
/** A shell reports a program that signal N ended as 128 + N. Undefined for any other exit code. */
export const crashSummary = (exitCode: number) => {
  if (exitCode <= 128 || exitCode > 128 + 64) return undefined;
  const signal = Object.entries(constants.signals).find(
    ([, number]) => number === exitCode - 128,
  )?.[0];
  return `crashed with exit code ${[exitCode, signal].filter(Boolean).join(", ")}`;
};
