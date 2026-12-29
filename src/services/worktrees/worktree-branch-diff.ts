import { Effect } from "effect";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import { changeTotals } from "../../contracts/worktrees/worktree-changes";
import { Git } from "../git/Git";
import { parseNumstat } from "../git/git-numstat";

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

/** Lines the branch changes and has not merged. Undefined without changes or a readable branch. */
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
    const { additions, deletions } = changeTotals(files);
    return { additions, deletions };
  },
  Effect.catch(() => Effect.succeed(undefined)),
);
