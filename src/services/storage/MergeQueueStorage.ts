import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  Semaphore,
  SubscriptionRef,
} from "effect";
import {
  MERGE_HISTORY_LIMIT,
  MergeBatchRecord,
} from "../../contracts/worktrees/merge-queue-history";
import { MergeQueueWorker } from "../../contracts/worktrees/merge-queue-work";
import { atomicWriteFile } from "./internal/atomicFile";

const MergeQueueDocument = Schema.Struct({
  /** Newest first. */
  batches: Schema.Array(MergeBatchRecord),
  /** Sessions whose finished work somebody keeps out of batches. */
  holds: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      by: Schema.Literals(["user", "agent"]),
      reason: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Sessions that were told to repair what stopped a queue. */
  repairs: Schema.Array(MergeQueueWorker),
});
export interface MergeQueueDocument extends Schema.Schema.Type<typeof MergeQueueDocument> {}

export class MergeQueueStorageError extends Schema.TaggedError<MergeQueueStorageError>()(
  "MergeQueueStorageError",
  { operation: Schema.String, message: Schema.String },
) {}

export class MergeQueueStorage extends Context.Service<
  MergeQueueStorage,
  {
    readonly state: SubscriptionRef.SubscriptionRef<MergeQueueDocument>;
    /** Shows the change at once, then saves it. */
    readonly update: (
      change: (document: MergeQueueDocument) => MergeQueueDocument,
    ) => Effect.Effect<void, MergeQueueStorageError>;
  }
>()("cake/services/storage/MergeQueueStorage") {}

const StoredDocument = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: MergeQueueDocument }),
);
const failure = (operation: string) => (cause: unknown) =>
  new MergeQueueStorageError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const bounded = (document: MergeQueueDocument): MergeQueueDocument => {
  const counts = new Map<string, number>();
  const batches = document.batches.filter(({ repository }) => {
    const count = (counts.get(repository) ?? 0) + 1;
    counts.set(repository, count);
    return count <= MERGE_HISTORY_LIMIT;
  });
  return batches.length === document.batches.length ? document : { ...document, batches };
};

/** A batch does not survive the app. What it had merged is in its record already. */
const interrupted = (batch: MergeBatchRecord, now: number): MergeBatchRecord =>
  batch.endedAt !== undefined
    ? batch
    : {
        ...batch,
        endedAt: now,
        checks: batch.checks.map((run) =>
          run.endedAt === undefined ? { ...run, endedAt: now, result: "stopped" } : run,
        ),
        problem: {
          summary: "Interrupted",
          detail:
            "Cake closed during this batch. Work that had not merged waits in the queue again.",
        },
      };

/** What the merge queue has to remember besides the declarations that wait in it. */
export const makeMergeQueueStorageLive = (stateDirectory: string) =>
  Layer.effect(
    MergeQueueStorage,
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(stateDirectory, "merge-queue.json");
      const load = Effect.gen(function* () {
        if (!(yield* files.exists(file))) return undefined;
        return (yield* Schema.decodeUnknownEffect(StoredDocument)(
          yield* files.readFileString(file),
        )).data;
      });
      const stored = yield* load.pipe(
        Effect.catch((cause) =>
          // Kept beside the new file, because it also says what is held.
          files
            .rename(file, `${file}.unreadable`)
            .pipe(
              Effect.ignore,
              Effect.andThen(
                Effect.logError("Merge queue history could not be read", { file, cause }),
              ),
              Effect.as(undefined),
            ),
        ),
      );
      const now = yield* Clock.currentTimeMillis;
      const state = yield* SubscriptionRef.make<MergeQueueDocument>({
        batches: stored?.batches.map((batch) => interrupted(batch, now)) ?? [],
        holds: stored?.holds ?? [],
        repairs: stored?.repairs ?? [],
      });
      const save = Effect.gen(function* () {
        const content = yield* Schema.encodeEffect(StoredDocument)({
          version: 1,
          data: yield* SubscriptionRef.get(state),
        }).pipe(Effect.mapError(failure("encode")));
        yield* atomicWriteFile(files, path, file, `${content}\n`, (stage, cause) =>
          failure(stage)(cause),
        );
      });
      const writing = yield* Semaphore.make(1);
      return MergeQueueStorage.of({
        state,
        update: Effect.fn("MergeQueueStorage.update")(function* (change) {
          const before = yield* SubscriptionRef.get(state);
          const after = yield* SubscriptionRef.updateAndGet(state, (document) =>
            bounded(change(document)),
          );
          // Each write takes what is current by then, so none can bring back an older document.
          if (after !== before) yield* writing.withPermits(1)(save);
        }),
      });
    }),
  );
