import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";

export class SavedImageError extends Schema.TaggedError<SavedImageError>()("SavedImageError", {
  message: Schema.String,
}) {}

/**
 * Copies of images that messages link to, kept after Cake deleted their checkout. A copy is found
 * by the path its link names, so messages keep their text and no index is needed.
 */
export class SavedImages extends Context.Service<
  SavedImages,
  {
    /** Where the copy of the image at this absolute path is, if there is one. */
    readonly copyOf: (path: string) => string;
    /**
     * Copies the images at these absolute paths that are inside the directory. A missing file is
     * skipped; any other problem fails. The oldest copies are deleted to stay within the limit.
     */
    readonly saveFrom: (
      directory: string,
      paths: readonly string[],
    ) => Effect.Effect<void, SavedImageError>;
  }
>()("cake/services/filesystem/SavedImages") {}

const defaultLimitBytes = 1_024 ** 3;

const isMissing = (cause: unknown) =>
  cause instanceof Error &&
  "code" in cause &&
  (cause.code === "ENOENT" || cause.code === "ENOTDIR");
const unlessMissing = <A>(read: Promise<A>) =>
  read.catch((cause: unknown) => {
    if (isMissing(cause)) return undefined;
    throw cause;
  });
const isInside = (directory: string, target: string) => {
  const path = relative(directory, target);
  return Boolean(path) && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};
const megabytes = (bytes: number) => `${Math.ceil(bytes / 1_024 ** 2)} MB`;

export const makeSavedImagesLive = (directory: string, limitBytes = defaultLimitBytes) =>
  Layer.effect(
    SavedImages,
    Effect.gen(function* () {
      const lock = yield* Semaphore.make(1);
      const copyOf = (path: string) =>
        join(
          directory,
          createHash("sha256").update(path).digest("hex") + extname(path).toLowerCase(),
        );

      const sourcesIn = async (checkout: string, paths: readonly string[]) => {
        const root = await unlessMissing(realpath(checkout));
        const sources: { readonly path: string; readonly size: number }[] = [];
        for (const path of new Set(paths)) {
          // The checkout can also be reached through another name, such as /tmp for /private/tmp.
          if (!isInside(checkout, path)) {
            const target = await unlessMissing(realpath(path));
            if (!root || !target || !isInside(root, target)) continue;
          }
          const metadata = await unlessMissing(stat(path));
          if (metadata?.isFile()) sources.push({ path, size: metadata.size });
        }
        return sources;
      };

      const makeRoom = async (incoming: number, replaced: ReadonlySet<string>) => {
        const copies = [];
        for (const name of await readdir(directory)) {
          const path = join(directory, name);
          if (replaced.has(path)) continue;
          const metadata = await unlessMissing(stat(path));
          if (metadata) copies.push({ path, size: metadata.size, savedAt: metadata.mtimeMs });
        }
        let total = incoming + copies.reduce((sum, { size }) => sum + size, 0);
        for (const copy of copies.sort((left, right) => left.savedAt - right.savedAt)) {
          if (total <= limitBytes) return;
          await rm(copy.path, { force: true });
          total -= copy.size;
        }
      };

      const copy = async (source: string) => {
        const target = copyOf(source);
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
          await copyFile(source, temporary, constants.COPYFILE_FICLONE);
          await chmod(temporary, 0o600);
          const now = new Date();
          await utimes(temporary, now, now);
          await rename(temporary, target);
        } catch (cause) {
          await rm(temporary, { force: true });
          throw cause;
        }
      };

      return SavedImages.of({
        copyOf,
        saveFrom: Effect.fn("SavedImages.saveFrom")((checkout, paths) =>
          Effect.tryPromise({
            try: async () => {
              const sources = await sourcesIn(checkout, paths);
              if (!sources.length) return;
              const incoming = sources.reduce((sum, { size }) => sum + size, 0);
              if (incoming > limitBytes)
                throw new Error(
                  `They take ${megabytes(incoming)}, and Cake keeps at most ${megabytes(limitBytes)}`,
                );
              await mkdir(directory, { recursive: true, mode: 0o700 });
              await makeRoom(incoming, new Set(sources.map(({ path }) => copyOf(path))));
              for (const { path } of sources) await copy(path);
            },
            catch: (cause) =>
              new SavedImageError({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          }).pipe(Effect.uninterruptible, lock.withPermits(1)),
        ),
      });
    }),
  );
