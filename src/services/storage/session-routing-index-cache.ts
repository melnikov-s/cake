import { Cache, Duration, Effect, Exit } from "effect";
import { readSessionDirectoryIndex, sessionDirectoryVersion } from "./session-files";

/** One retained filename index per directory. The caller checks live versions and serializes refreshes. */
export const makeSessionDirectoryIndexCache = Effect.fn("SessionArchiveStorage.filenameIndexes")(
  () =>
    Cache.makeWith(
      (directory: string) =>
        Effect.tryPromise({
          try: async () => {
            const version = await sessionDirectoryVersion(directory);
            if (version === undefined) return undefined;
            return { version, index: await readSessionDirectoryIndex(directory) };
          },
          catch: (cause) => cause,
        }),
      {
        capacity: 2048,
        timeToLive: (exit) =>
          Exit.isSuccess(exit) && exit.value !== undefined ? Duration.infinity : Duration.zero,
      },
    ),
);
