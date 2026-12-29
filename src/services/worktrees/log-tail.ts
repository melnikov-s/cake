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
