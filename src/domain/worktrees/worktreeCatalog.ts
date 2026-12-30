import { Clock, Duration, Effect, type FileSystem, Result, Schema, Stream } from "effect";
import { WorktreeStats } from "../../contracts/worktrees/worktree-changes";
import {
  isOpenWorktree,
  type WorktreeRecord,
  type WorktreeCatalogEntry,
  type ManagedWorktreeCatalogUpdate,
} from "../../contracts/worktrees/managed-worktree-data";
import type { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type { Git } from "../../services/git/Git";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { localDefaultBranch } from "../../services/git/default-branch";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { outstandingStats, worktreeStats } from "../../services/worktrees/worktree-branch-diff";
import { runningWorkChanges, workingSessions } from "../projects/projectActivity";

const entry = (record: WorktreeRecord, defaultBranch: string | undefined): WorktreeCatalogEntry =>
  defaultBranch ? { ...record, defaultBranch } : record;

/** How long a worktree with a working session goes between two reads of its files. */
const REFRESH_INTERVAL = Duration.seconds(7);

/** What was last shown for each worktree, by its path. */
type ShownStats = Map<string, WorktreeStats | undefined>;

/** New work if there is any, otherwise what the last merge changed. */
const readStats = Effect.fn("WorktreeCatalog.readStats")(function* (
  record: WorktreeRecord,
  shown: ShownStats,
) {
  const retired = record.resolvedFrom === "landed";
  // Without a checkpoint, an old squash merge would look like new work.
  const unknownMerge = record.state === "landed" && !record.landedSourceCommit;
  if (retired || unknownMerge) return record.landedStats;
  if (isOpenWorktree(record)) {
    const live = yield* Effect.result(worktreeStats(record));
    if (Result.isSuccess(live)) {
      if (live.success !== "unsettled") return live.success ?? record.landedStats;
      if (shown.has(record.worktreePath)) return shown.get(record.worktreePath);
    }
  }
  // Without readable files, the branch still has its commits.
  return (yield* outstandingStats(record)) ?? record.landedStats;
});

/** Enrich at the backend observation boundary, once per Project in each update, not per row. */
const projectUpdate = Effect.fn("WorktreeCatalog.projectUpdate")(function* (
  update: ManagedWorktreeCatalogUpdate,
  shown: ShownStats,
): Effect.fn.Return<ManagedWorktreeCatalogUpdate, never, Git | FileSystem.FileSystem> {
  const statsOf = (record: WorktreeRecord) =>
    readStats(record, shown).pipe(
      Effect.tap((stats) => Effect.sync(() => shown.set(record.worktreePath, stats))),
    );
  if (update._tag === "Snapshot") {
    const defaults = new Map(
      yield* Effect.forEach(
        [...new Set(update.worktrees.map((record) => record.projectPath))],
        (root) => localDefaultBranch(root).pipe(Effect.map((branch) => [root, branch] as const)),
      ),
    );
    return {
      _tag: "Snapshot" as const,
      worktrees: yield* Effect.forEach(
        update.worktrees,
        (record) =>
          statsOf(record).pipe(
            Effect.map((contributionStats) => ({
              ...entry(record, defaults.get(record.projectPath)),
              contributionStats,
            })),
          ),
        { concurrency: 4 },
      ),
    };
  }
  const worktree = update.event.worktree;
  const defaultBranch = yield* localDefaultBranch(worktree.projectPath);
  return {
    _tag: "Event" as const,
    event: {
      _tag: "Upserted" as const,
      worktree: {
        ...entry(worktree, defaultBranch),
        contributionStats: yield* statsOf(worktree),
      },
    },
  };
});

const sameDirectories = Schema.toEquivalence(Schema.Array(Schema.String));
const sameStats = Schema.toEquivalence(Schema.UndefinedOr(WorktreeStats));

/** The Working Directories in which a session works right now. */
const busyDirectories = Effect.fn("WorktreeCatalog.busyDirectories")(function* () {
  const { live, sessionIds } = yield* workingSessions();
  const directories = live
    .filter(({ sessionId }) => sessionIds.has(sessionId))
    .map(({ workingDirectory }) => workingDirectory);
  return [...new Set(directories)].sort();
});

/**
 * The directories whose files are due for a read: the busy ones at every interval, and each of them
 * once more when its work ends. Edits send no notice. Without work this only waits.
 */
const dueDirectories = Effect.fn("WorktreeCatalog.dueDirectories")(function* () {
  let busy: ReadonlyArray<string> = [];
  let readAt = 0;
  const due = new Set<string>();
  return (yield* runningWorkChanges()).pipe(
    Stream.mapEffect(busyDirectories),
    Stream.changesWith(sameDirectories),
    Stream.mapEffect((current) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        if (busy.length === 0) readAt = now;
        for (const directory of busy) if (!current.includes(directory)) due.add(directory);
        busy = current;
      }),
    ),
    Stream.switchMap(() => {
      // Counts from the last read, so sessions that start and stop often don't put it off.
      const next = Effect.gen(function* () {
        const elapsed = (yield* Clock.currentTimeMillis) - readAt;
        yield* Effect.sleep(Math.max(0, Duration.toMillis(REFRESH_INTERVAL) - elapsed));
        readAt = yield* Clock.currentTimeMillis;
        for (const directory of busy) due.add(directory);
      });
      return Stream.concat(
        due.size > 0 ? Stream.succeed(undefined) : Stream.empty,
        busy.length > 0 ? Stream.fromEffectRepeat(next) : Stream.empty,
      );
    }),
    // Reads that take longer than the interval must not queue up.
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.map(() => {
      const directories = [...due];
      due.clear();
      return directories;
    }),
    Stream.filter((directories) => directories.length > 0),
  );
});

/** Reads these directories again, and returns only those whose numbers differ from the last ones. */
const changedStats = Effect.fn("WorktreeCatalog.changedStats")(function* (
  directories: ReadonlyArray<string>,
  shown: ShownStats,
) {
  const records = yield* (yield* ManagedWorktrees).records();
  const updates = yield* Effect.forEach(
    records.filter(
      (record) =>
        !record.mergeBatch && isOpenWorktree(record) && directories.includes(record.worktreePath),
    ),
    Effect.fnUntraced(function* (worktree) {
      const before = shown.get(worktree.worktreePath);
      const update = yield* projectUpdate(
        { _tag: "Event", event: { _tag: "Upserted", worktree } },
        shown,
      );
      return sameStats(before, shown.get(worktree.worktreePath)) ? [] : [update];
    }),
    { concurrency: 4 },
  );
  return updates.flat();
});

/** Display metadata is ephemeral and never written into Managed Worktree lifecycle storage. */
export const observe = (): Stream.Stream<
  ManagedWorktreeCatalogUpdate,
  ManagedWorktreeError,
  | ManagedWorktrees
  | Git
  | FileSystem.FileSystem
  | SessionCatalogChanges
  | Effect.Services<ReturnType<typeof workingSessions>>
  | Effect.Services<ReturnType<typeof runningWorkChanges>>
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const worktrees = yield* ManagedWorktrees;
      const changes = yield* SessionCatalogChanges;
      // Existing activity notifications cover turn start/settlement (including abort).
      // Refresh the source and worktrees landing there: target advancement changes outstanding
      // stats even when a child's HEAD is unchanged. Title/read changes do no Git work.
      // A resync means activity notices were missed, so every worktree's stats may be stale.
      const refreshes = changes.initialThenChanges(Stream.empty).pipe(
        Stream.filter(
          (change) =>
            change._tag === "Resync" ||
            change._tag === "ProjectSessionActivityChanged" ||
            change._tag === "ProjectSessionTurnSettled" ||
            change._tag === "ProjectSessionChanged",
        ),
        Stream.mapEffect((change) =>
          worktrees.records().pipe(
            Effect.map((records) =>
              records
                .filter(
                  (record) =>
                    !record.mergeBatch &&
                    (change._tag === "Resync" ||
                      (record.projectPath === change.projectPath &&
                        (record.worktreePath === change.workingDirectory ||
                          (record.parentWorktreePath ?? record.projectPath) ===
                            change.workingDirectory))),
                )
                .map((worktree): ManagedWorktreeCatalogUpdate => ({
                  _tag: "Event",
                  event: { _tag: "Upserted", worktree },
                })),
            ),
          ),
        ),
        Stream.flatMap(Stream.fromIterable),
      );
      const shown: ShownStats = new Map();
      const updates = Stream.merge(worktrees.observe(), refreshes, { haltStrategy: "left" }).pipe(
        Stream.map((update) => ({ _tag: "Update" as const, update })),
      );
      const due = (yield* dueDirectories()).pipe(
        Stream.map((directories) => ({ _tag: "Due" as const, directories })),
      );
      // One at a time, so a slow read can't follow and undo a newer change of its record.
      return Stream.merge(updates, due, { haltStrategy: "left" }).pipe(
        Stream.mapEffect((item) =>
          item._tag === "Update"
            ? Effect.map(projectUpdate(item.update, shown), (update) => [update])
            : changedStats(item.directories, shown),
        ),
        Stream.flatMap(Stream.fromIterable),
      );
    }),
  );
