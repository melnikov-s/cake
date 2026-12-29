import { Effect, Schema } from "effect";
import { squashOntoMergeBase } from "../../contracts/worktrees/worktree-merge-data";
import type { WorktreeRepository } from "./WorktreeRepository";

type RepositoryGit = Pick<WorktreeRepository, "git" | "gitOptional">;

/** The commits a replay takes: those of `source` that neither `base` nor `onto` has. */
interface ReplayRange {
  readonly source: string;
  readonly base: string;
  readonly onto: string;
}

/** Replaying drops these commits, with any change made in them. */
export const mergeCommitsIn = Effect.fn("ManagedWorktrees.mergeCommitsIn")(function* (
  { git }: RepositoryGit,
  cwd: string,
  { source, base, onto }: ReplayRange,
) {
  const merges = yield* git(cwd, "rev-list", "--merges", source, `^${base}`, `^${onto}`);
  return merges.split("\n").filter(Boolean);
});

/** The result of a merge has what merge commits changed, so a replay that kept it must match. */
export const matchesMerge = Effect.fn("ManagedWorktrees.matchesMerge")(function* (
  { git, gitOptional }: RepositoryGit,
  cwd: string,
  { source, onto }: Pick<ReplayRange, "source" | "onto">,
  tip: string,
) {
  const merged = yield* gitOptional(cwd, ["merge-tree", "--write-tree", onto, source]);
  const tree = (yield* git(cwd, "rev-parse", `${tip}^{tree}`)).trim();
  return merged._tag === "Some" && merged.value === tree;
});

/** Whether a merge commit differs from what Git makes of its parents alone. Any doubt is yes. */
export const hasOwnChanges = Effect.fn("ManagedWorktrees.hasOwnChanges")(function* (
  repository: RepositoryGit,
  cwd: string,
  merge: string,
) {
  const [onto, source, ...others] = (yield* repository.git(cwd, "rev-parse", `${merge}^@`))
    .split("\n")
    .filter(Boolean);
  if (!onto || !source || others.length) return true;
  return !(yield* matchesMerge(repository, cwd, { onto, source }, merge));
});

/** Replaying a branch would lose changes. The branch and its target are as they were. */
export class MergeCommitChangesError extends Schema.TaggedError<MergeCommitChangesError>()(
  "MergeCommitChangesError",
  { merges: Schema.Array(Schema.String), target: Schema.String },
) {
  override get message() {
    const { merges, target } = this;
    const commits = merges.map((merge) => merge.slice(0, 12)).join(", ");
    return `Cake replays the commits of this branch onto ${target}, which drops merge commits. Some changes are only in a merge commit (${commits}) and would be lost, so Cake stopped. The branch and ${target} are unchanged.\n\nTo keep the changes, put the work of the branch into one ordinary commit in its worktree, then try again:\n${squashOntoMergeBase(target)}`;
  }
}
