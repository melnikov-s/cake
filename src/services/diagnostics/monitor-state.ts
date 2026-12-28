import { Effect, FileSystem, Path, Schema } from "effect";
import { atomicWriteFile } from "../storage/internal/atomicFile";

/** A limit that was respected this long and is then exceeded again is news again. */
const FORGET_WARNING_AFTER = 7 * 24 * 60 * 60_000;
const MAX_REMEMBERED = 100;

/** When each cause of a warning was last over its limit. */
export const SavedWarnings = Schema.Record(
  Schema.String,
  Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
);

/** Remembers what the user was told, so that one problem alerts once. */
export function makeWarnings(saved: typeof SavedWarnings.Type = {}) {
  const warned = new Map(Object.entries(saved));
  return {
    /** The causes that are not known yet. All of them are known afterwards. */
    news: (causes: readonly string[], time: number) => {
      for (const [cause, at] of warned) if (time - at >= FORGET_WARNING_AFTER) warned.delete(cause);
      const news = causes.filter((cause) => !warned.has(cause));
      for (const cause of causes) {
        // Moves it to the end, so that the oldest are first.
        warned.delete(cause);
        warned.set(cause, time);
      }
      for (const cause of [...warned.keys()].slice(0, -MAX_REMEMBERED)) warned.delete(cause);
      return news;
    },
    save: (): typeof SavedWarnings.Type => Object.fromEntries(warned),
  };
}

/** What a monitor keeps across restarts: one small JSON file, which it may lose. */
export const openMonitorState = Effect.fn("MonitorState.open")(function* <A>(
  file: string,
  schema: Schema.Codec<A, unknown>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const codec = Schema.fromJsonString(schema);
  const saved = yield* Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return undefined;
    return yield* Schema.decodeUnknownEffect(codec)(yield* fs.readFileString(file));
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("A resource history is unreadable; starting a new one", cause).pipe(
        Effect.as(undefined),
      ),
    ),
  );
  const save = Effect.fn("MonitorState.save")(function* (value: A) {
    const text = yield* Schema.encodeEffect(codec)(value).pipe(Effect.orDie);
    yield* atomicWriteFile(fs, path, file, text, (_, cause) => cause).pipe(
      Effect.catch((cause) => Effect.logWarning("Could not save a resource history", cause)),
    );
  });
  return { saved, save };
});
