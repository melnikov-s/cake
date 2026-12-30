import { posix } from "node:path";
import { Effect, FileSystem, Option, Stream } from "effect";
import type { ChangedFile } from "../../contracts/worktrees/worktree-changes";
import { Git } from "./Git";

/** Lines of a file, or null if it is binary. Reads in parts, and of a binary file only the first part. */
const countLines = Effect.fnUntraced(function* (file: string) {
  let lines = 0;
  let last: number | undefined;
  const binary = yield* (yield* FileSystem.FileSystem).stream(file).pipe(
    Stream.map((bytes) => {
      // Git's default binary heuristic scans the first 8000 bytes for NUL.
      if (last === undefined && bytes.subarray(0, 8000).includes(0)) return true;
      for (const byte of bytes) if (byte === 10) lines++;
      last = bytes.at(-1);
      return false;
    }),
    Stream.takeUntil((found) => found),
    Stream.runLast,
  );
  if (Option.getOrElse(binary, () => false)) return null;
  return last === undefined || last === 10 ? lines : lines + 1;
});

/** Files that Git neither tracks nor ignores, with the lines that committing them would add. */
export const untrackedFiles = Effect.fn("Git.untrackedFiles")(function* (
  workingDirectory: string,
): Effect.fn.Return<
  Omit<ChangedFile, "workingTreeExists">[],
  Effect.Error<ReturnType<Git["Service"]["run"]>>,
  Git | FileSystem.FileSystem
> {
  const fs = yield* FileSystem.FileSystem;
  const output = yield* (yield* Git).run(workingDirectory, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  return yield* Effect.forEach(
    output.split("\0").filter(Boolean),
    (path) => {
      const file = posix.join(workingDirectory, path);
      return fs.readLink(file).pipe(
        // Git stores a link as one line, and never what it points to.
        Effect.as<number | null>(1),
        Effect.catch(() => countLines(file)),
        // A nested repository, or a file that is gone or unreadable by now.
        Effect.orElseSucceed(() => null),
        Effect.map((additions) => ({
          path,
          deleted: false,
          additions,
          deletions: additions === null ? null : 0,
        })),
      );
    },
    { concurrency: 8 },
  );
});
