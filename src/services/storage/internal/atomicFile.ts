import { Data, Effect } from "effect";
import type { FileSystem, Path, PlatformError } from "effect";
import { countDiskWrite } from "../../diagnostics/disk-write-ledger";

export type AtomicFileStage = "write" | "rename";

/** Keeps the system's reason, so that a recorded failure says why and not only what. */
class AtomicFileFailure extends Data.TaggedError("AtomicFileFailure")<{
  readonly stage: AtomicFileStage;
  readonly cause: PlatformError.PlatformError;
}> {}

const replaceFile = Effect.fn("atomicWriteFile")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
  content: string,
  options?: { readonly sync: boolean; readonly onCommitted?: () => Effect.Effect<void> },
) {
  const temporary = `${target}.${crypto.randomUUID()}.tmp`;
  const failed = (stage: AtomicFileStage) =>
    Effect.mapError(
      (cause: PlatformError.PlatformError) => new AtomicFileFailure({ stage, cause }),
    );

  // Storage directories under CakePaths are not created anywhere else, so a
  // first write on a fresh machine is what brings them into existence.
  yield* fileSystem
    .makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 })
    .pipe(failed("write"));

  return yield* Effect.acquireUseRelease(
    Effect.succeed(temporary),
    (file) =>
      fileSystem.writeFileString(file, content, { mode: 0o600 }).pipe(
        Effect.tap(() => Effect.sync(() => countDiskWrite(target, content))),
        Effect.andThen(fileSystem.chmod(file, 0o600)),
        Effect.andThen(
          options?.sync
            ? Effect.scoped(
                Effect.flatMap(fileSystem.open(file, { flag: "r+" }), (handle) => handle.sync),
              )
            : Effect.void,
        ),
        failed("write"),
        Effect.andThen(() => {
          const rename = fileSystem.rename(file, target).pipe(failed("rename"));
          // A commit observer must run if rename succeeds, even if interrupted during rename.
          return options?.onCommitted
            ? rename.pipe(Effect.andThen(options.onCommitted), Effect.uninterruptible)
            : rename;
        }),
      ),
    (file) => fileSystem.remove(file, { force: true }).pipe(Effect.ignore),
  ).pipe(Effect.annotateLogs({ target: path.basename(target) }));
});

/** Ensures the target's directory, writes beside the target, atomically
 *  replaces it, and always removes leftovers. */
export const atomicWriteFile = <E>(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
  content: string,
  onError: (stage: AtomicFileStage, cause: PlatformError.PlatformError) => E,
  options?: { readonly sync: boolean; readonly onCommitted?: () => Effect.Effect<void> },
): Effect.Effect<void, E> =>
  replaceFile(fileSystem, path, target, content, options).pipe(
    Effect.mapError(({ stage, cause }) => onError(stage, cause)),
  );
