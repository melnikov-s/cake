import { Schema } from "effect";
import { MergeReturn } from "./merge-queue-work";

/** Proportionate task validation with no known clear regression caused by the change.
 * Unrelated failures and infrastructure timeouts are diagnostics, not global green gates.
 * These explicit assertions are never inferred from completion prose. Cake binds readiness
 * to the worktree's current HEAD; `validatedCommit` (full or prefix) only asserts it. */
export const MergeReadiness = Schema.Struct({
  readyToMerge: Schema.Boolean,
  taskCompleted: Schema.Boolean,
  /** Required unless the project's merge queue runs the final checks. */
  validationPassed: Schema.optionalKey(Schema.Boolean),
  validatedCommit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-fA-F]{7,64}$/))),
});
export interface MergeReadiness extends Schema.Schema.Type<typeof MergeReadiness> {}

/** Eligibility accepts current-run metadata; it does not authorize automatic landing. */
export const MergeReadinessResult = Schema.Union([
  Schema.Struct({ eligible: Schema.Literal(true) }),
  Schema.Struct({ eligible: Schema.Literal(false), reason: Schema.NonEmptyString }),
]);
export type MergeReadinessResult = typeof MergeReadinessResult.Type;

export const AutoMergeOutcome = Schema.Struct({
  targetBranch: Schema.String,
  landedCommit: Schema.optionalKey(Schema.String),
  merged: Schema.Boolean,
  resolutionSucceeded: Schema.Boolean,
  message: Schema.String,
});
export interface AutoMergeOutcome extends Schema.Schema.Type<typeof AutoMergeOutcome> {}

/** Presentation only: never grants landing or resolution authority. */
export function autoMergeOutcomeLabel(outcome: AutoMergeOutcome): string {
  if (!outcome.merged) return "Merge blocked";
  return outcome.resolutionSucceeded ? "Merged and resolved" : "Merged, not resolved";
}

export const ProjectAutoMerge = Schema.Struct({
  projectPath: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  epoch: Schema.String,
  status: Schema.String,
});
export interface ProjectAutoMerge extends Schema.Schema.Type<typeof ProjectAutoMerge> {}

export const AutoMergeRequest = Schema.Struct({
  /** Absent on legacy declarations: never authorize without a fresh owning-project declaration. */
  projectPath: Schema.optionalKey(Schema.NonEmptyString),
  readyToMerge: Schema.Boolean,
  id: Schema.String,
  sessionId: Schema.String,
  workspacePath: Schema.String,
  coordinatorSessionId: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(AutoMergeOutcome),
  epoch: Schema.String,
  runId: Schema.String,
  attempt: Schema.optionalKey(Schema.Int),
  commit: Schema.String,
  /** Successful turn settlement. Null retains completion evidence from older journals. */
  settledAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Presentation only: new input or resolution retired the old task decision. */
  reviewSuperseded: Schema.optionalKey(Schema.Boolean),
  /** Follow-up validation/repair sequence, not a retry budget; absent on an original declaration. */
  repairAttempt: Schema.optionalKey(Schema.Int),
  /** Exact predecessor declaration; counts alone do not prove repair lineage. */
  repairOfRequestId: Schema.optionalKey(Schema.String),
  state: Schema.Literals(["pending", "ready", "landing", "landed", "failed", "canceled"]),
  message: Schema.optionalKey(Schema.String),
  /** When it joined the merge queue, in epoch milliseconds. It waits there while it is `ready`,
   * also across restarts, so new input takes it out like any other readiness. */
  queuedAt: Schema.optionalKey(Schema.Number),
  /** Declared without `validationPassed`, because the merge queue checks it. Nothing else may merge
   * it, also when the project has no check command any more. */
  needsQueueCheck: Schema.optionalKey(Schema.Literal(true)),
  /** The notice that told Project Chat why the merge queue stopped with this work in it. */
  stopNoticeId: Schema.optionalKey(Schema.String),
  /** Set once the merge queue gave the work back. */
  returned: Schema.optionalKey(MergeReturn),
});
export interface AutoMergeRequest extends Schema.Schema.Type<typeof AutoMergeRequest> {}

/** One repository's merge queue, as its projects show it. */
/**
 * When batches of a project's merge queue start. It is the project's Auto-merge preference: with a
 * queue, on means `automatic` and off means `manual`, so there is no second switch to keep in step.
 */
export const MergeBatchStart = Schema.Literals(["automatic", "manual"]);
export type MergeBatchStart = typeof MergeBatchStart.Type;

export const MergeQueue = Schema.Struct({
  /** Every registered project on the repository that has work in the queue. */
  projectPaths: Schema.Array(Schema.NonEmptyString),
  /** In the order they joined. */
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      inBatch: Schema.Boolean,
      /** It keeps its place, and no batch takes it until it is released. */
      held: Schema.optionalKey(Schema.Literal(true)),
      /** Chosen for the batch that starts next. */
      chosen: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** When the next batch may start, in epoch milliseconds. */
  startsAt: Schema.optionalKey(Schema.Number),
  /** Whose decision each project's work waits for. Its timer does not run. */
  managers: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        projectPath: Schema.NonEmptyString,
        sessionId: Schema.String,
        /** Why this session cannot decide any more. */
        problem: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  /** What the running batch does. */
  activity: Schema.optionalKey(Schema.Literals(["combining", "checking", "searching", "merging"])),
  /** Why nothing merges right now: a few words for the button, and the whole explanation. */
  problem: Schema.optionalKey(
    Schema.Struct({
      summary: Schema.String,
      detail: Schema.String,
      /** Whom it is about. Absent if nobody has to repair anything. */
      cause: Schema.optionalKey(Schema.Literals(["target", "batch"])),
      /** The check that found it. */
      checkId: Schema.optionalKey(Schema.String),
    }),
  ),
  /** The last batch ended early, and the sessions of it start again only with a new one. */
  stopped: Schema.optionalKey(Schema.Literals(["problem", "user", "agent"])),
  /** Somebody stopped the running batch, and it is about to end. */
  stopping: Schema.optionalKey(Schema.Literal(true)),
});
export interface MergeQueue extends Schema.Schema.Type<typeof MergeQueue> {}
