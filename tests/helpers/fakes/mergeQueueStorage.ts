import { Effect, Layer, SubscriptionRef } from "effect";
import {
  MergeQueueStorage,
  type MergeQueueDocument,
} from "../../../src/services/storage/MergeQueueStorage";

/** Keeps batches, holds and repairs in memory, from nothing. */
export const emptyMergeQueueStorage = () =>
  Layer.effect(
    MergeQueueStorage,
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<MergeQueueDocument>({
        batches: [],
        holds: [],
        repairs: [],
        running: [],
        paused: [],
        outside: [],
        afterMerge: [],
      });
      return MergeQueueStorage.of({
        state,
        update: (change) => SubscriptionRef.update(state, change),
      });
    }),
  );
