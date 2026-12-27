import { Effect, Stream } from "effect";
import type {
  WorktreeRecord,
  WorktreeCatalogEntry,
  ManagedWorktreeCatalogUpdate,
} from "../../contracts/worktrees/managed-worktree-data";
import type { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type { Git } from "../../services/git/Git";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { localDefaultBranch } from "../../services/git/default-branch";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { outstandingStats } from "../../services/worktrees/worktree-branch-diff";

const entry = (record: WorktreeRecord, defaultBranch: string | undefined): WorktreeCatalogEntry =>
  defaultBranch ? { ...record, defaultBranch } : record;

/** New work if there is any, otherwise what the last merge changed. */
const readStats = Effect.fn("WorktreeCatalog.readStats")(function* (record: WorktreeRecord) {
  const retired = record.resolvedFrom === "landed";
  // Without a checkpoint, an old squash merge would look like new work.
  const unknownMerge = record.state === "landed" && !record.landedSourceCommit;
  if (retired || unknownMerge) return record.landedStats;
  return (yield* outstandingStats(record)) ?? record.landedStats;
});

/** Enrich at the backend observation boundary, once per Project in each update, not per row. */
const projectUpdate = Effect.fn("WorktreeCatalog.projectUpdate")(function* (
  update: ManagedWorktreeCatalogUpdate,
): Effect.fn.Return<ManagedWorktreeCatalogUpdate, never, Git> {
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
          readStats(record).pipe(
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
        contributionStats: yield* readStats(worktree),
      },
    },
  };
});

/** Display metadata is ephemeral and never written into Managed Worktree lifecycle storage. */
export const observe = (): Stream.Stream<
  ManagedWorktreeCatalogUpdate,
  ManagedWorktreeError,
  ManagedWorktrees | Git | SessionCatalogChanges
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
      return Stream.merge(worktrees.observe(), refreshes, { haltStrategy: "left" }).pipe(
        Stream.mapEffect(projectUpdate),
      );
    }),
  );
