import { Schema } from "effect";
import { MergeQueue } from "./auto-merge";

/** A full ID, so that it names exactly one commit. */
const ReviewedCommit = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, {
    expected: "the full commit ID from worktrees.mergeQueue",
  }),
);
const SessionId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

/** A session and the commit of it that the merge manager looked at. */
export const ReviewedSession = Schema.Struct({ sessionId: SessionId, commit: ReviewedCommit });
export interface ReviewedSession extends Schema.Schema.Type<typeof ReviewedSession> {}

export const StartMergeBatchInput = Schema.Struct({
  sessions: Schema.Array(ReviewedSession).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export interface StartMergeBatchInput extends Schema.Schema.Type<typeof StartMergeBatchInput> {}

export const RequestCorrectionInput = Schema.Struct({
  sessionId: SessionId,
  commit: ReviewedCommit,
  instructions: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(16_384))),
});
export interface RequestCorrectionInput extends Schema.Schema.Type<typeof RequestCorrectionInput> {}

/** What Cake found out about work that a manager's batch could not merge. */
export const MergeFinding = Schema.Struct({ problem: Schema.String, evidence: Schema.String });
export interface MergeFinding extends Schema.Schema.Type<typeof MergeFinding> {}

export const MergeBatchResult = Schema.Struct({
  batchId: Schema.String,
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      title: Schema.String,
      commit: Schema.String,
      outcome: Schema.Literals(["merged", "needs-correction", "not-merged"]),
      landedCommit: Schema.optionalKey(Schema.String),
      detail: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Why the whole batch stopped. No session is to blame. */
  problem: Schema.optionalKey(Schema.String),
});
export interface MergeBatchResult extends Schema.Schema.Type<typeof MergeBatchResult> {}

export const ManagedMergeQueue = Schema.Struct({
  projectPath: Schema.String,
  autoMerge: Schema.Boolean,
  checkCommand: Schema.String,
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      title: Schema.String,
      /** Only `waiting` work can start. */
      status: Schema.Literals(["unsettled", "waiting", "held", "in-batch", "returned", "failed"]),
      reason: Schema.optionalKey(Schema.String),
      commit: Schema.String,
      worktreePath: Schema.String,
      baseBranch: Schema.String,
      queuedAt: Schema.optionalKey(Schema.String),
      /** Whether the session claims that its own checks passed. */
      validationClaimed: Schema.Boolean,
      finding: Schema.optionalKey(MergeFinding),
    }),
  ),
  /** What the queue of this repository does now, also for other projects on it. */
  activity: MergeQueue.fields.activity,
  problem: MergeQueue.fields.problem,
  lastBatch: Schema.optionalKey(MergeBatchResult),
});
export interface ManagedMergeQueue extends Schema.Schema.Type<typeof ManagedMergeQueue> {}

export const StartMergeBatchResult = Schema.Struct({ batchId: Schema.String });
export interface StartMergeBatchResult extends Schema.Schema.Type<typeof StartMergeBatchResult> {}

/** The sessions whose work the queue tries again. */
export const RestartMergeQueueResult = Schema.Struct({ sessionIds: Schema.Array(Schema.String) });
export interface RestartMergeQueueResult extends Schema.Schema.Type<
  typeof RestartMergeQueueResult
> {}

export interface MergeQueueControl {
  inspect(): Promise<ManagedMergeQueue>;
  startBatch(input: StartMergeBatchInput): Promise<StartMergeBatchResult>;
  requestCorrection(input: RequestCorrectionInput): Promise<void>;
}
