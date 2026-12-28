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
