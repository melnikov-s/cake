import { Effect } from "effect";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";

/** Projects on one repository share one queue. */
export const repositoryOf = Effect.fn("MergeQueue.repositoryOf")(function* (projectPath: string) {
  // Without a readable repository, the project is a queue of its own and shows the error.
  return yield* (yield* ManagedWorktrees)
    .repositoryIdentity(projectPath)
    .pipe(Effect.orElseSucceed(() => projectPath));
});
