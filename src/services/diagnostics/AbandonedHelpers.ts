import { Context, Effect, Layer, Path, Schema, Semaphore } from "effect";
import { ChildProcessSpawner } from "effect/process";
import {
  helperLimits,
  type AbandonedHelper,
  type HelperReading,
} from "../../contracts/application/helper-processes";
import { formatMemory } from "../../contracts/application/process-use";
import { makeWarnings, openMonitorState, SavedWarnings } from "./monitor-state";
import { trackedHelpers } from "./native-helpers";
import { readProcesses, type ProcessIdentity } from "./process-identity";

/** Linux derives start times from a clock that is adjusted, so they can differ by a second. */
const SAME_START_MS = 2_000;
const MAX_SAVED = 64;

const SavedHelper = Schema.Struct({
  pid: Schema.Int,
  startedAt: Schema.Number,
  part: Schema.String.check(Schema.isMaxLength(40)),
  /** The Cake that started it. While that runs, it is the parent. */
  owner: Schema.Int,
});
type SavedHelper = typeof SavedHelper.Type;
const SavedHelpers = Schema.Struct({
  version: Schema.Literal(1),
  helpers: Schema.Array(SavedHelper),
  warned: SavedWarnings,
});

const isSame = (helper: SavedHelper, { pid, startedAt }: ProcessIdentity) =>
  helper.pid === pid && Math.abs(helper.startedAt - startedAt) <= SAME_START_MS;
const keyOf = ({ pid, startedAt }: Pick<SavedHelper, "pid" | "startedAt">) => `${pid}:${startedAt}`;

function warningText(abandoned: readonly AbandonedHelper[]) {
  const [first] = abandoned;
  if (!first) return null;
  const memory = formatMemory(abandoned.reduce((sum, { memoryBytes }) => sum + memoryBytes, 0));
  const which =
    abandoned.length === 1
      ? `A ${first.part} helper that Cake started is still running, although ${first.reason === "earlier-run" ? "the Cake that started it has ended" : "Cake told it to stop"}: process ${first.pid}, ${memory} of memory.`
      : `${abandoned.length} helpers that Cake started are still running, although Cake no longer uses them: processes ${abandoned.map(({ pid }) => pid).join(", ")}, ${memory} of memory.`;
  return `${which} Cake does not stop such processes by itself.`;
}

export interface HelperCheck {
  readonly reading: HelperReading;
  /** The kinds of abandoned helpers that the user has not been told about. */
  readonly news: readonly string[];
}

/**
 * Finds helpers that Cake started and left behind. Only processes that Cake wrote down when it
 * started them are considered, by number and start time. Nothing is ever stopped.
 */
export class AbandonedHelpers extends Context.Service<
  AbandonedHelpers,
  {
    /** As of the last periodic pass. Null where the operating system cannot say. */
    readonly read: () => Effect.Effect<HelperReading | null>;
    readonly check: () => Effect.Effect<HelperCheck | undefined>;
  }
>()("cake/services/diagnostics/AbandonedHelpers") {}

export const makeAbandonedHelpersLive = (options: {
  readonly stateDirectory: string;
  readonly limits?: HelperReading["limits"];
  readonly tracked?: typeof trackedHelpers;
  readonly now?: () => number;
}) =>
  Layer.effect(
    AbandonedHelpers,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const lock = yield* Semaphore.make(1);
      const now = options.now ?? Date.now;
      const limits = options.limits ?? helperLimits;
      const tracked = options.tracked ?? trackedHelpers;
      const { saved, save } = yield* openMonitorState(
        path.join(options.stateDirectory, "helper-processes.json"),
        SavedHelpers,
      );
      const warnings = makeWarnings(saved?.warned);
      let known: readonly SavedHelper[] = saved?.helpers ?? [];
      /** In how many passes in a row each one was found abandoned. A pass is a minute awake. */
      let passes = new Map<string, number>();
      let abandoned: readonly AbandonedHelper[] = [];
      let available = true;

      const describe = (): HelperReading => ({
        running: tracked().filter(({ stopping }) => !stopping).length,
        abandoned,
        limits,
        warning: warningText(abandoned),
      });

      const check = Effect.fn("AbandonedHelpers.check")(function* () {
        const current = tracked();
        const pids = [...new Set([...current, ...known].map(({ pid }) => pid))];
        // Without helpers there is nothing to ask the system for.
        const running = pids.length
          ? yield* readProcesses(pids).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            )
          : [];
        available = running !== undefined;
        if (!running) return undefined;
        const mine = current.flatMap(({ pid, part, stopping }) => {
          const found = running.find(
            (entry) => entry.pid === pid && entry.parentPid === process.pid,
          );
          return found
            ? [
                {
                  ...found,
                  part,
                  owner: process.pid,
                  left: stopping,
                  reason: "did-not-stop" as const,
                },
              ]
            : [];
        });
        const others = known.flatMap((helper) => {
          const found = running.find((entry) => isSame(helper, entry));
          if (!found || mine.some(({ pid }) => pid === found.pid)) return [];
          // The system gives a process a new parent when the old one ends.
          const left = found.parentPid !== helper.owner;
          return [{ ...found, ...helper, left, reason: "earlier-run" as const }];
        });
        const all = [...mine, ...others].slice(0, MAX_SAVED);
        passes = new Map(
          all
            .filter(({ left }) => left)
            .map((helper) => [keyOf(helper), (passes.get(keyOf(helper)) ?? 0) + 1]),
        );
        abandoned = all
          // The first pass only starts the clock.
          .filter((helper) => (passes.get(keyOf(helper)) ?? 0) > limits.minutes)
          .map(({ part, pid, startedAt, memoryBytes, reason }) => ({
            part,
            pid,
            startedAt: new Date(startedAt).toISOString(),
            memoryBytes,
            reason,
          }));
        const news = warnings.news([...new Set(abandoned.map(({ part }) => part))], now());
        const next = all.map(({ pid, startedAt, part, owner }) => ({
          pid,
          startedAt,
          part,
          owner,
        }));
        const changed = next.map(keyOf).join() !== known.map(keyOf).join();
        known = next;
        if (changed || news.length)
          yield* save({ version: 1, helpers: known, warned: warnings.save() });
        return { reading: describe(), news };
      });

      return AbandonedHelpers.of({
        read: Effect.fn("AbandonedHelpers.read")(() =>
          Effect.sync(() => (available ? describe() : null)),
        ),
        check: () => lock.withPermit(check()),
      });
    }),
  );
