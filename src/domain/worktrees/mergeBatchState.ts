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

/** The running batch goes on without this work, and does not take it either. */
export const withoutMembers = (
  batch: MergeBatchState,
  left: ReadonlySet<string>,
): MergeBatchState =>
  batch.running
    ? {
        ...batch,
        running: {
          ...batch.running,
          requestIds: new Set([...batch.running.requestIds].filter((id) => !left.has(id))),
          ...(batch.running.adding
            ? { adding: new Map([...batch.running.adding].filter(([id]) => !left.has(id))) }
            : null),
        },
      }
    : batch;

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
