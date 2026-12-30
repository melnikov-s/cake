import { isAbsolute, join } from "node:path";
import { Effect, FileSystem } from "effect";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import {
  changeTotals,
  type ContributionStats,
  type WorktreeStats,
} from "../../contracts/worktrees/worktree-changes";
import { Git } from "../git/Git";
import { parseNumstat } from "../git/git-numstat";
import { untrackedFiles } from "../git/untracked-files";

/** Where a branch left its base, its last merge or a merge batch's combined commit. Resolve mutable
 * refs on every call. */
export const outstandingRange = Effect.fn("WorktreeBranchDiff.outstandingRange")(function* (
  projectPath: string,
  source: string,
  target: string,
  landedSourceCommit?: WorktreeRecord["landedSourceCommit"],
  combinedCommits: WorktreeRecord["combinedCommits"] = [],
) {
  const git = yield* Git;
  const run = (args: readonly string[]) => git.run(projectPath, args);
  const tip = (yield* run(["rev-parse", "--verify", `${source}^{commit}`])).trim();
  const targetTip = (yield* run(["rev-parse", "--verify", `${target}^{commit}`])).trim();
  let base = (yield* run(["merge-base", targetTip, tip])).trim();
  // Only use a checkpoint on this source's ancestry, newer than the current merge-base.
  const nearest = Effect.fn("WorktreeBranchDiff.nearest")(function* (commit: string) {
    const checkpoint = (yield* run(["merge-base", commit, tip])).trim();
    const common = (yield* run(["merge-base", base, checkpoint])).trim();
    return common === base ? checkpoint : base;
  });
  // Squash landing acknowledges source history without making it an ancestor of the target.
  if (landedSourceCommit) base = yield* nearest(landedSourceCommit);
  // The agent can still be on an earlier combination, and Git deletes those that no branch has.
  for (const commit of combinedCommits)
    base = yield* nearest(commit).pipe(Effect.orElseSucceed(() => base));
  return { base, tip, targetTip };
});

const lineTotals = (files: Parameters<typeof changeTotals>[0]): ContributionStats => {
  const { additions, deletions } = changeTotals(files);
  return { additions, deletions };
};

/** Lines the branch's commits change and that are not merged. Undefined without changes or a readable branch. */
export const outstandingStats = Effect.fn("WorktreeBranchDiff.outstandingStats")(
  function* (record: WorktreeRecord, source = `refs/heads/${record.branch}`) {
    const { base, tip } = yield* outstandingRange(
      record.projectPath,
      source,
      `refs/heads/${record.baseBranch}`,
      record.landedSourceCommit,
      record.combinedCommits,
    );
    if (base === tip) return undefined;
    const output = yield* (yield* Git).run(record.projectPath, [
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      base,
      tip,
      "--",
    ]);
    const files = yield* Effect.try(() => parseNumstat(output));
    if (files.length === 0) return undefined;
    return lineTotals(files);
  },
  Effect.catch(() => Effect.succeed(undefined)),
);

const unfinishedOperation = Effect.fn("WorktreeBranchDiff.unfinishedOperation")(function* (
  checkout: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const markers = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
  const output = yield* (yield* Git).run(checkout, [
    "rev-parse",
    ...markers.flatMap((marker) => ["--git-path", marker]),
  ]);
  for (const path of output.split("\n").filter(Boolean))
    if (yield* fs.exists(isAbsolute(path) ? path : join(checkout, path))) return true;
  return false;
});

/**
 * Lines that the unmerged commits and the files on disk change together, as one net diff.
 * "unsettled" while Git is in the middle of a merge or rebase, and undefined without changes.
 * The agent can use Git at the same time, so this never locks the index.
 */
export const worktreeStats = Effect.fn("WorktreeBranchDiff.worktreeStats")(function* (
  record: WorktreeRecord,
) {
  const checkout = record.checkoutPath ?? record.worktreePath;
  if (yield* unfinishedOperation(checkout)) return "unsettled" as const;
  const git = yield* Git;
  // `git diff` writes a refreshed index unless told not to, even with --no-optional-locks.
  const diff = (...args: string[]) =>
    git
      .run(checkout, [
        "--no-optional-locks",
        "--literal-pathspecs",
        "-c",
        "diff.autoRefreshIndex=false",
        "diff",
        "--raw",
        "--numstat",
        "-z",
        "--no-renames",
        ...args,
      ])
      .pipe(Effect.flatMap((output) => Effect.try(() => parseNumstat(output))));
  const { base, tip } = yield* outstandingRange(
    checkout,
    "HEAD",
    `refs/heads/${record.baseBranch}`,
    record.landedSourceCommit,
    record.combinedCommits,
  );
  // Before the diffs: a file that is added in between is in both, and then counts as tracked.
  const untracked = yield* untrackedFiles(checkout);
  const onDisk = Effect.fnUntraced(function* (from: string) {
    const tracked = new Map((yield* diff(from, "--")).map((file) => [file.path, file]));
    for (const file of untracked) {
      const known = tracked.get(file.path);
      if (!known) tracked.set(file.path, file);
      else if (known.deleted) {
        // Git no longer tracks it, but it is still there.
        const [change] = yield* diff(`${from}:${file.path}`, "--", file.path);
        if (change) tracked.set(file.path, change);
        else tracked.delete(file.path);
      }
    }
    return [...tracked.values()];
  });
  const uncommitted = yield* onDisk(tip);
  const committed = base === tip ? [] : yield* diff(base, tip, "--");
  const total =
    uncommitted.length === 0 ? committed : base === tip ? uncommitted : yield* onDisk(base);
  // An operation that began since then leaves its own files on disk.
  if (yield* unfinishedOperation(checkout)) return "unsettled" as const;
  if (uncommitted.length === 0) return total.length > 0 ? lineTotals(total) : undefined;
  return {
    ...lineTotals(total),
    split: { committed: lineTotals(committed), uncommitted: lineTotals(uncommitted) },
  } satisfies WorktreeStats;
});
