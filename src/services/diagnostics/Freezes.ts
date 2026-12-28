import { Context, Effect, Layer, Path, Schema, Semaphore } from "effect";
import {
  causedByCake,
  Freeze,
  freezeLimits,
  placeOf,
  type FreezeReading,
} from "../../contracts/application/freezes";
import { startFreezeWatch, takeUnfinishedFreeze } from "./freeze-watch";
import type { HostProcesses } from "./HostProcesses";
import { makeWarnings, openMonitorState, SavedWarnings } from "./monitor-state";
import { shutdownDiagnostics } from "./shutdown-diagnostics";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const MAX_KEPT = 50;
const SHOWN = 10;
/** Different code that freezes Cake is different news, but not without end. */
const MAX_NEWS_PER_DAY = 3;

const SavedFreezes = Schema.Struct({
  version: Schema.Literal(1),
  freezes: Schema.Array(Freeze),
  warned: SavedWarnings,
});

/** Without its line, which another build changes. */
function causeOf(freeze: Freeze) {
  return `${freeze.where}:${placeOf(freeze)?.replace(/:\d+:\d+$/, "") ?? "unknown"}`;
}

const names = { main: "Cake", window: "A Cake window" } as const;
const plainSeconds = (seconds: number) => `${seconds} ${seconds === 1 ? "second" : "seconds"}`;

function warningText(freezes: readonly Freeze[], total: number) {
  const [latest] = freezes;
  if (!latest) return null;
  const { where, seconds, ended } = latest;
  const how = ended
    ? `did not respond for ${plainSeconds(seconds)}`
    : `did not respond for at least ${plainSeconds(seconds)} and had not recovered when this was recorded`;
  return `${names[where]} ${how}.${total > 1 ? ` That was one of ${total} freezes in the last 24 hours.` : ""}`;
}

interface FreezeNews {
  readonly freeze: Freeze;
  readonly message: string;
}
export interface FreezeCheck {
  readonly reading: FreezeReading;
  /** Freezes that Cake caused, in code that the user has not been told about. */
  readonly news: readonly FreezeNews[];
}

/** Times that Cake's main process or one of its windows did not respond. */
export class Freezes extends Context.Service<
  Freezes,
  {
    readonly read: () => Effect.Effect<FreezeReading>;
    readonly check: () => Effect.Effect<FreezeCheck>;
  }
>()("cake/services/diagnostics/Freezes") {}

export const makeFreezesLive = (options: {
  readonly stateDirectory: string;
  readonly host: HostProcesses;
  readonly limits?: FreezeReading["limits"];
  readonly now?: () => number;
  /** Starting is slow and nobody uses Cake yet, so it is not watched. */
  readonly startAfter?: number;
}) =>
  Layer.effect(
    Freezes,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const now = options.now ?? Date.now;
      const limits = options.limits ?? freezeLimits;
      const lock = yield* Semaphore.make(1);
      const { saved, save } = yield* openMonitorState(
        path.join(options.stateDirectory, "freezes.json"),
        SavedFreezes,
      );
      const warnings = makeWarnings(saved?.warned);
      const file = path.join(options.stateDirectory, "unfinished-freeze.json");
      /** Newest first. */
      let freezes = saved?.freezes ?? [];
      const unchecked = new Map<string, Freeze>();
      const add = (freeze: Freeze) => {
        unchecked.set(freeze.id, freeze);
        freezes = [freeze, ...freezes.filter(({ id }) => id !== freeze.id)]
          .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
          .slice(0, MAX_KEPT);
      };
      const unfinished = takeUnfinishedFreeze(file);
      if (unfinished) add(unfinished);

      let watch: Awaited<ReturnType<typeof startFreezeWatch>> | undefined;
      yield* Effect.acquireRelease(
        Effect.promise(async () => {
          watch = await startFreezeWatch({
            seconds: limits.seconds,
            file,
            windows: options.host.windows,
            onFreeze: add,
            quitting: () => shutdownDiagnostics.quitting,
          });
        }),
        () => Effect.promise(async () => watch?.stop()),
      ).pipe(Effect.delay(options.startAfter ?? 30_000), Effect.forkScoped);

      const within = (duration: number) =>
        freezes.filter(({ at }) => Date.parse(at) > now() - duration);
      const describe = (): FreezeReading => {
        const period = (duration: number) => {
          const own = within(duration).filter(causedByCake);
          return {
            count: own.length,
            longestSeconds: Math.max(0, ...own.map(({ seconds }) => seconds)),
          };
        };
        const day = within(DAY).filter(causedByCake);
        return {
          watchingMain: watch?.watchingMain() ?? false,
          lastHour: period(HOUR),
          lastDay: period(DAY),
          recent: within(DAY).slice(0, SHOWN),
          limits,
          warning: warningText(day, day.length),
        };
      };

      return Freezes.of({
        read: Effect.fn("Freezes.read")(() => Effect.sync(describe)),
        check: Effect.fn("Freezes.check")(() =>
          lock.withPermit(
            Effect.gen(function* () {
              const found = [...unchecked.values()];
              unchecked.clear();
              const kept = within(DAY);
              const expired = kept.length < freezes.length;
              freezes = kept;
              for (const freeze of found) {
                const place = placeOf(freeze);
                yield* Effect.logWarning("Cake did not respond", {
                  source: freeze.where,
                  seconds: freeze.seconds,
                  busy: freeze.busy,
                  ended: freeze.ended,
                  ...(place ? { at: place } : null),
                });
              }
              const own = found.filter(causedByCake);
              const time = now();
              const today = Object.values(warnings.save()).filter((at) => at > time - DAY).length;
              const causes = warnings.news([...new Set(own.map(causeOf))], time);
              const news = causes
                .slice(0, Math.max(0, MAX_NEWS_PER_DAY - today))
                .map((cause) => own.find((freeze) => causeOf(freeze) === cause)!)
                .map((freeze) => ({ freeze, message: warningText([freeze], 1)! }));
              if (found.length || expired)
                yield* save({ version: 1, freezes, warned: warnings.save() });
              return { reading: describe(), news };
            }),
          ),
        ),
      });
    }),
  );
