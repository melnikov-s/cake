import { Effect, SubscriptionRef } from "effect";
import {
  WorktreeLandingCoordinator,
  type MergeBatchState,
} from "../../services/worktrees/WorktreeLandingCoordinator";

/** The batch of a repository in this app run. */
export const batchOf = Effect.fn("MergeQueue.batchOf")(function* (repository: string) {
  return (yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state)).mergeBatches?.get(
    repository,
  );
});

export const updateBatch = Effect.fn("MergeQueue.updateBatch")(function* (
  repository: string,
  change: (state: MergeBatchState) => MergeBatchState,
) {
  yield* SubscriptionRef.update((yield* WorktreeLandingCoordinator).state, (state) => ({
    ...state,
    mergeBatches: new Map(state.mergeBatches).set(
      repository,
      change(state.mergeBatches?.get(repository) ?? {}),
    ),
  }));
});
