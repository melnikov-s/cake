import { Context, Effect, FileSystem, Layer, Path, Schema, Semaphore } from "effect";
import {
  diskWriteLimits,
  formatDiskBytes,
  type DiskWritePeriod,
  type DiskWriteReading,
} from "../../contracts/application/disk-writes";
import { atomicWriteFile } from "../storage/internal/atomicFile";
import { DAY, diskWriteLedger, SavedDiskWrites, type DiskWriteLedger } from "./disk-write-ledger";

const SAVE_INTERVAL = 60 * 60_000;
/** A cause that stayed below its limit this long and then returns is news again. */
const FORGET_WARNING_AFTER = 7 * DAY;
const TOTAL = "total";

/** The files over the daily file limit, or the total when no single file explains it. */
function excessiveDiskWrites(day: DiskWritePeriod): readonly string[] {
  const files = day.files
    .filter(({ bytes }) => bytes >= diskWriteLimits.fileBytesPerDay)
    .map(({ file }) => file);
  if (files.length) return files;
  return day.bytes >= diskWriteLimits.totalBytesPerDay ? [TOTAL] : [];
}

function warningText(day: DiskWritePeriod, causes: readonly string[]) {
  if (!causes.length) return null;
  const top = day.files[0];
  const mostly = top && top.bytes * 2 >= day.bytes ? `, mostly to ${top.file}` : "";
  return `Cake wrote ${formatDiskBytes(day.bytes)} to disk in the last 24 hours${mostly}. That is far more than usual and wears out the drive over time.`;
}

export interface DiskWriteCheck {
  readonly reading: DiskWriteReading;
  /** Causes over a limit that the user has not been told about. */
  readonly news: readonly string[];
}

export class DiskWrites extends Context.Service<
  DiskWrites,
  {
    readonly read: () => Effect.Effect<DiskWriteReading>;
    /** The periodic pass: also remembers causes it returned as news, and saves the history. */
    readonly check: () => Effect.Effect<DiskWriteCheck>;
  }
>()("cake/services/diagnostics/DiskWrites") {}

export const makeDiskWritesLive = <R>(options: {
  readonly stateDirectory: string;
  /** This process's running total from the operating system, if it keeps one. */
  readonly systemBytes: () => Effect.Effect<number | undefined, never, R>;
  readonly ledger?: DiskWriteLedger;
  readonly now?: () => number;
}) =>
  Layer.effect(
    DiskWrites,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const context = yield* Effect.context<R>();
      const lock = yield* Semaphore.make(1);
      const ledger = options.ledger ?? diskWriteLedger;
      const now = options.now ?? Date.now;
      const file = path.join(options.stateDirectory, "disk-writes.json");

      const saved = yield* Effect.gen(function* () {
        if (!(yield* fs.exists(file))) return undefined;
        return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SavedDiskWrites))(
          yield* fs.readFileString(file),
        );
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Disk write history is unreadable; starting a new one", cause).pipe(
            Effect.as(undefined),
          ),
        ),
      );
      ledger.restore(saved?.buckets ?? []);
      const warned = new Map(Object.entries(saved?.warned ?? {}));
      let savedAt = now();

      const save = Effect.fn("DiskWrites.save")(function* () {
        savedAt = now();
        const document: SavedDiskWrites = {
          version: 1,
          buckets: ledger.save(),
          warned: Object.fromEntries(warned),
        };
        yield* atomicWriteFile(fs, path, file, JSON.stringify(document), (_, cause) => cause).pipe(
          Effect.catch((cause) => Effect.logWarning("Could not save disk write history", cause)),
        );
      });
      yield* Effect.addFinalizer(() => lock.withPermit(save()));

      const measure = Effect.fn("DiskWrites.measure")(function* () {
        const total = yield* options.systemBytes().pipe(Effect.provideContext(context));
        if (total !== undefined) ledger.recordSystem(total);
        const { countedSince, lastHour, lastDay } = ledger.periods();
        const causes = excessiveDiskWrites(lastDay);
        const reading: DiskWriteReading = {
          countedSince: countedSince === null ? null : new Date(countedSince).toISOString(),
          lastHour,
          lastDay,
          limits: diskWriteLimits,
          warning: warningText(lastDay, causes),
        };
        return { reading, causes };
      });

      return DiskWrites.of({
        read: Effect.fn("DiskWrites.read")(() =>
          lock.withPermit(measure().pipe(Effect.map(({ reading }) => reading))),
        ),
        check: Effect.fn("DiskWrites.check")(() =>
          lock.withPermit(
            Effect.gen(function* () {
              const { reading, causes } = yield* measure();
              const time = now();
              for (const [cause, at] of warned)
                if (time - at >= FORGET_WARNING_AFTER) warned.delete(cause);
              const news = causes.filter((cause) => !warned.has(cause));
              for (const cause of causes) warned.set(cause, time);
              if (news.length || time - savedAt >= SAVE_INTERVAL) yield* save();
              return { reading, news };
            }),
          ),
        ),
      });
    }),
  );
