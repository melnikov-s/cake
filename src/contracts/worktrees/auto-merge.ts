import { Schema } from "effect";
import { MergeQueueProblem } from "./merge-queue-history";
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
  Schema.Struct({
    eligible: Schema.Literal(true),
    /** Why Project Chat keeps it from landing for now. */
    landingHold: Schema.optionalKey(Schema.String),
    /** It merges without the merge queue and its full check. */
    fastTrack: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({ eligible: Schema.Literal(false), reason: Schema.NonEmptyString }),
]);
export type MergeReadinessResult = typeof MergeReadinessResult.Type;

export const AutoMergeOutcome = Schema.Struct({
  targetBranch: Schema.String,
  landedCommit: Schema.optionalKey(Schema.String),
  merged: Schema.Boolean,
  resolutionSucceeded: Schema.Boolean,
  /** What the user reads. */
  message: Schema.String,
  /** What the agent that is told also needs to act. The user does not see it. */
  instructions: Schema.optionalKey(Schema.String),
  /** What happened, if it is not about whether the work merged. */
  label: Schema.optionalKey(Schema.String),
  /** Raw output behind the message. */
  output: Schema.optionalKey(Schema.String),
  /** The session that Cake gave the merge batch that this is about. */
  agentSessionId: Schema.optionalKey(Schema.String),
});
export interface AutoMergeOutcome extends Schema.Schema.Type<typeof AutoMergeOutcome> {}

/** Presentation only: never grants landing or resolution authority. */
export function autoMergeOutcomeLabel(outcome: AutoMergeOutcome): string {
  if (outcome.label) return outcome.label;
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
  /** Of a session that no permanent chat started. Theirs is in the launch record. */
  title: Schema.optionalKey(Schema.String),
  /** Who hears how it ends: whoever delegated the session. */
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
   * it, also when the project has no check command any more, unless the session is on the fast
   * track. */
  needsQueueCheck: Schema.optionalKey(Schema.Literal(true)),
  /** The notice that told Project Chat why the merge queue stopped with this work in it. */
  stopNoticeId: Schema.optionalKey(Schema.String),
  /** Set once the merge queue gave the work back. */
  returned: Schema.optionalKey(MergeReturn),
});
export interface AutoMergeRequest extends Schema.Schema.Type<typeof AutoMergeRequest> {}

/** The message of a declaration that ended because its session was resolved. */
export const withdrawnByResolution = "Session resolved";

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
      /** What whoever holds it in the queue wrote about that. A landing hold has its own reason. */
      holdReason: Schema.optionalKey(Schema.String),
      /** Chosen for the batch that starts next. */
      chosen: Schema.optionalKey(Schema.Literal(true)),
      /** Somebody added it to the running batch, which takes it before its next check. */
      adding: Schema.optionalKey(Schema.Literal(true)),
      /** Why the running batch did not take it although somebody added it. */
      notAdded: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Sessions that have merged and are not closed yet. They are not among `sessions` any more. */
  closing: Schema.optionalKey(Schema.Array(Schema.String)),
  /** When the next batch may start, in epoch milliseconds. */
  startsAt: Schema.optionalKey(Schema.Number),
  /** It starts before that once so many sessions wait. */
  triggerSessions: Schema.optionalKey(Schema.Int),
  /** Other active sessions that can still join this automatic batch. */
  workingSessions: Schema.optionalKey(Schema.Int),
  /** Work this automatic batch can take, excluding held, manual and managed work. */
  readySessions: Schema.optionalKey(Schema.Int),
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
  /** What the running batch does. `repairing`: its check failed, and an agent decides what to do. */
  activity: Schema.optionalKey(Schema.Literals(["combining", "checking", "repairing", "merging"])),
  /** The session that Cake gave the running batch after its check failed. */
  agentSessionId: Schema.optionalKey(Schema.String),
  /** The user merges the running batch without the rest of its check. */
  mergingNow: Schema.optionalKey(Schema.Literal(true)),
  /** Why work that the user merged now, beside the running batch, did not merge. */
  notMerged: Schema.optionalKey(MergeQueueProblem),
  /** Why nothing merges right now. */
  problem: Schema.optionalKey(MergeQueueProblem),
  /** The target branch fails the check without the batch, so the work waits for a repair there. */
  paused: Schema.optionalKey(MergeQueueProblem),
  /** The last batch ended early, and the sessions of it start again only with a new one. */
  stopped: Schema.optionalKey(Schema.Literals(["problem", "user", "agent"])),
  /** Somebody stopped the running batch, and it is about to end. */
  stopping: Schema.optionalKey(Schema.Literal(true)),
});
export interface MergeQueue extends Schema.Schema.Type<typeof MergeQueue> {}
