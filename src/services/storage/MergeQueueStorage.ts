import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  SchemaGetter,
  Semaphore,
  SubscriptionRef,
} from "effect";
import { UncheckedMerge } from "../../contracts/worktrees/fast-track";
import { MergeFinding, MergeRepair } from "../../contracts/worktrees/merge-manager";
import {
  FailedTests,
  MergeQueueProblem,
  MERGE_HISTORY_LIMIT,
  MergeBatchRecord,
  MergeCheckRun,
} from "../../contracts/worktrees/merge-queue-history";
import { MergeQueueWorker } from "../../contracts/worktrees/merge-queue-work";
import { MergeCheckProcess } from "../worktrees/MergeCheckProcesses";
import { atomicWriteFile } from "./internal/atomicFile";

const FailedMergeCheck = Schema.Struct({
  passed: Schema.Literal(false),
  reason: Schema.Literals(["exit", "crash", "timeout", "start"]),
  message: Schema.String,
  logPath: Schema.String,
  failedTests: Schema.optional(FailedTests),
  error: Schema.optional(Schema.String),
  lastLine: Schema.optional(Schema.String),
  failedStep: Schema.optional(Schema.Int),
  failureNote: Schema.optional(Schema.String),
  endedAt: Schema.optional(Schema.Number),
  run: Schema.optional(MergeCheckRun),
  /** The step that it failed in. Undefined if Cake cannot tell. */
  step: Schema.optional(Schema.Int),
  /** What failed before Cake ran only these tests again. */
  first: Schema.optionalKey(Schema.Struct({ failedTests: FailedTests, logPath: Schema.String })),
});
export interface FailedMergeCheck extends Schema.Schema.Type<typeof FailedMergeCheck> {}

/** Versions that ran one step at a time had one or none, and others kept what failed during a sleep.
 * What is lost here is only checked again. It is read as unknown, because the default of a list around
 * it compares the file with the encoded side, where nothing catches the error. */
const Failures = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Array(FailedMergeCheck), {
    decode: SchemaGetter.passthrough({ strict: false }),
    encode: SchemaGetter.passthrough({ strict: false }),
  }),
  Schema.catchDecoding(() => Effect.succeedSome([])),
  Schema.withDecodingDefaultKey(Effect.succeed([])),
);

/** What finished runs showed about one commit, for one project's command. */
const KnownMergeCheck = Schema.Struct({
  projectPath: Schema.String,
  script: Schema.String,
  commit: Schema.String,
  /** Where the target was. */
  target: Schema.String,
  /** One for each step of the command. */
  results: Schema.Array(Schema.Literals(["passed", "failed", "not-run", "decided"])),
  /** What failed in a step on this commit, by name. */
  failures: Schema.Array(Schema.Tuple([Schema.Int, Schema.Array(Schema.String)])),
  /** Runs that failed last in their steps, while nothing has followed from that yet. */
  open: Failures,
  /** The last word on this commit, unless somebody decides to check it again. */
  verdict: Failures,
});
export interface KnownMergeCheck extends Schema.Schema.Type<typeof KnownMergeCheck> {}

const RunningMergeCheck = Schema.Struct({
  /** Its run in the history. */
  runId: Schema.String,
  projectPath: Schema.String,
  worktreePath: Schema.String,
  /** The result counts only for this commit and these steps of this command. */
  commit: Schema.String,
  script: Schema.String,
  parts: Schema.Array(Schema.Struct({ step: Schema.Int, command: Schema.optional(Schema.String) })),
  target: Schema.String,
  timeoutSeconds: Schema.Number,
  /** Only the tests that this names run, for the second time on this commit. */
  retryNote: Schema.optionalKey(Schema.String),
  /** The declarations it is for, with their commands. */
  members: Schema.Array(Schema.Struct({ operationId: Schema.String, check: Schema.String })),
  process: MergeCheckProcess,
});
export interface RunningMergeCheck extends Schema.Schema.Type<typeof RunningMergeCheck> {}

/** A batch that has not ended, with everything that another run of Cake needs to go on with it. */
const RunningMergeBatch = Schema.Struct({
  batchId: Schema.String,
  repository: Schema.String,
  startedBy: Schema.Union([
    Schema.Struct({ by: Schema.Literals(["timer", "user", "project-chat"]) }),
    Schema.Struct({
      by: Schema.Literal("manager"),
      projectPath: Schema.String,
      managerSessionId: Schema.String,
      repair: Schema.optionalKey(MergeRepair),
    }),
  ]),
  /** The declarations it started with, and those that are still in it. */
  chosen: Schema.Array(Schema.String),
  requestIds: Schema.Array(Schema.String),
  stoppedBy: Schema.optionalKey(Schema.Literals(["user", "agent"])),
  /** The next three are the maps of `mergeBatch`, by the same keys. */
  checkouts: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  tips: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  findings: Schema.Array(Schema.Tuple([Schema.String, MergeFinding])),
  /** The commit of the manager's repair, and the combined commit that it is on. */
  repaired: Schema.optionalKey(Schema.Struct({ onto: Schema.String, commit: Schema.String })),
  checked: Schema.Array(KnownMergeCheck),
  /** Each is saved before it starts and removed together with saving its result. */
  checks: Schema.Array(RunningMergeCheck).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The same in files of versions that ran one step at a time. */
  check: Schema.optionalKey(RunningMergeCheck),
});
export interface RunningMergeBatch extends Omit<
  Schema.Schema.Type<typeof RunningMergeBatch>,
  "check"
> {}

/**
 * A batch that waits because the target branch fails the same check without it. It outlives Cake,
 * so that a restart neither forgets it nor checks again what is known to fail.
 */
const PausedMergeBatch = Schema.Struct({
  batchId: Schema.String,
  repository: Schema.String,
  projectPath: Schema.String,
  startedBy: Schema.Literals(["timer", "user", "project-chat"]),
  targetBranch: Schema.String,
  /** The commit of the target that failed. */
  target: Schema.String,
  /** The declarations that were in the batch. */
  requestIds: Schema.Array(Schema.String),
  problem: MergeQueueProblem,
  agentSessionId: Schema.optionalKey(Schema.String),
  /** Sessions that were named for the repair and ended without one, with what became of them. */
  ended: Schema.Array(
    Schema.Struct({ sessionId: Schema.String, title: Schema.String, reason: Schema.String }),
  ),
});
export interface PausedMergeBatch extends Schema.Schema.Type<typeof PausedMergeBatch> {}

/** A merge into a project's own checkout after which its command has not finished yet. */
const PendingAfterMerge = Schema.Struct({
  projectPath: Schema.String,
  targetBranch: Schema.String,
  commit: Schema.String,
});
export interface PendingAfterMerge extends Schema.Schema.Type<typeof PendingAfterMerge> {}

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
  /** Absent in files of older versions, whose batches ended with Cake. */
  running: Schema.Array(RunningMergeBatch).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The next two are absent in files of older versions. One for a repository and branch. */
  paused: Schema.Array(PausedMergeBatch).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** What merged without the queue, newest first. */
  outside: Schema.Array(UncheckedMerge).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** One for each project at most, the latest merge. Absent in files of older versions. */
  afterMerge: Schema.Array(PendingAfterMerge).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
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

type StoredRunningBatch = Schema.Schema.Type<typeof RunningMergeBatch>;
const StoredDocument = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: MergeQueueDocument }),
);
const failure = (operation: string) => (cause: unknown) =>
  new MergeQueueStorageError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** The newest ones of each repository. */
const latest = <A extends { readonly repository: string }>(items: ReadonlyArray<A>) => {
  const counts = new Map<string, number>();
  return items.filter(({ repository }) => {
    const count = (counts.get(repository) ?? 0) + 1;
    counts.set(repository, count);
    return count <= MERGE_HISTORY_LIMIT;
  });
};
const bounded = (document: MergeQueueDocument): MergeQueueDocument => {
  const batches = latest(document.batches);
  const outside = latest(document.outside);
  return batches.length === document.batches.length && outside.length === document.outside.length
    ? document
    : { ...document, batches, outside };
};

/** No run of Cake goes on with this batch. What it had merged is in its record already. */
export const interruptedBatch = (batch: MergeBatchRecord, now: number): MergeBatchRecord =>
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
      const running = (stored?.running ?? []).map(({ check, ...batch }: StoredRunningBatch) =>
        check ? { ...batch, checks: [check] } : batch,
      );
      const state = yield* SubscriptionRef.make<MergeQueueDocument>({
        batches:
          stored?.batches.map((batch) =>
            running.some(({ batchId }) => batchId === batch.id)
              ? batch
              : interruptedBatch(batch, now),
          ) ?? [],
        holds: stored?.holds ?? [],
        repairs: stored?.repairs ?? [],
        running,
        paused: stored?.paused ?? [],
        outside: stored?.outside ?? [],
        afterMerge: stored?.afterMerge ?? [],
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
