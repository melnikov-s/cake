import { Schema } from "effect";
import { LandingHoldReason } from "../project-sessions/session-reporting";
import { MergeBatchStart } from "../application/application-data";
import { MergeQueue } from "./auto-merge";
import { MergeBatchRecord } from "./merge-queue-history";
import { MergeQueueWork } from "./merge-queue-work";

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

const Reason = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(1024)));
const repairFields = {
  target: ReviewedCommit,
  reason: Reason,
  /** Only from the agent of a batch: the sessions without whose work the repair would be wrong or
   * for nothing. Absent if it needs every session that it was made with. */
  sessionIds: Schema.optionalKey(
    Schema.Array(SessionId).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  ),
};
export const MergeRepair = Schema.Union([
  Schema.Struct({
    ...repairFields,
    patch: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(262144)),
  }),
  /** What this commit changes on top of the combined commit that Cake gave the batch's agent. */
  Schema.Struct({ ...repairFields, commit: ReviewedCommit }),
]);
export type MergeRepair = typeof MergeRepair.Type;

/** What has to run for one step of the check command. */
const StepPlan = Schema.Struct({
  /** The step, exactly as Cake listed it. */
  step: Schema.String,
  /** Needed if the batch also has work of other projects, which have their own steps. */
  projectPath: Schema.optionalKey(Schema.String),
  /** `all`: the whole step. `part`: `command` in its place. `keep`: nothing. */
  run: Schema.Literals(["all", "part", "keep"]),
  command: Schema.optionalKey(
    Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(16384))),
  ),
  /** For `part` and `keep`: why the earlier result still counts. The user sees it. */
  reason: Schema.optionalKey(Reason),
});
export const MergeRecheck = Schema.Struct({
  /** The checked commit whose results the plan builds on. */
  commit: ReviewedCommit,
  steps: Schema.Array(StepPlan).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export interface MergeRecheck extends Schema.Schema.Type<typeof MergeRecheck> {}

export const RunMergeCommandInput = Schema.Struct({
  sessions: Schema.Array(ReviewedSession).check(Schema.isMaxLength(100)),
  command: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(16384))),
});
export interface RunMergeCommandInput extends Schema.Schema.Type<typeof RunMergeCommandInput> {}

export const StartMergeBatchInput = Schema.Struct({
  repair: Schema.optionalKey(MergeRepair),
  /** Only for the agent of a batch, which has to say what runs again. */
  recheck: Schema.optionalKey(MergeRecheck),
  sessions: Schema.Array(ReviewedSession).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export interface StartMergeBatchInput extends Schema.Schema.Type<typeof StartMergeBatchInput> {}

/** Waiting work for the batch that runs. The ID says which one, because it can end meanwhile. */
export const AddToMergeBatchInput = Schema.Struct({
  batchId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  sessions: StartMergeBatchInput.fields.sessions,
});
export interface AddToMergeBatchInput extends Schema.Schema.Type<typeof AddToMergeBatchInput> {}
export const AddToMergeBatchResult = Schema.Struct({
  batchId: Schema.String,
  /** What stays in the queue. The batch can also still leave out what conflicts with it. */
  notAdded: Schema.Array(Schema.Struct({ sessionId: SessionId, reason: Schema.String })),
});
export interface AddToMergeBatchResult extends Schema.Schema.Type<typeof AddToMergeBatchResult> {}

/** At most one of them. */
export const InspectMergeQueueInput = Schema.Struct({
  /** Everything about this batch. */
  batchId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  /** The latest batches in short. */
  history: Schema.optionalKey(Schema.Boolean),
});
export interface InspectMergeQueueInput extends Schema.Schema.Type<typeof InspectMergeQueueInput> {}

export const StopMergeBatchInput = Schema.Struct({
  reason: Schema.optionalKey(Reason),
  /** Only for the agent of a batch: its run in which the target alone failed the same way. */
  targetRun: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  ),
});
export interface StopMergeBatchInput extends Schema.Schema.Type<typeof StopMergeBatchInput> {}

/** Exactly one of `batchId` and `sessions`. */
export const MergeNowInput = Schema.Struct({
  /** The running batch, as it stands. */
  batchId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  /** Only this work. It leaves the running batch if it is in it. */
  sessions: Schema.optionalKey(StartMergeBatchInput.fields.sessions),
  /** Sessions that merge although they are on hold. The user has seen the reasons. */
  heldSessionIds: Schema.optionalKey(Schema.Array(SessionId).check(Schema.isMaxLength(100))),
  /** Sessions that joined the running batch after a repair. The user has seen that they are in it. */
  joinedSessionIds: Schema.optionalKey(Schema.Array(SessionId).check(Schema.isMaxLength(100))),
  /** The target commit that the user agreed to, after Cake said that the target moved. */
  target: Schema.optionalKey(ReviewedCommit),
});
export interface MergeNowInput extends Schema.Schema.Type<typeof MergeNowInput> {}
export const MergeNowResult = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("merging"),
    batchId: Schema.String,
    /** For work that waits: the repair of its last batch. */
    repair: Schema.optionalKey(
      Schema.Struct({
        reason: Schema.String,
        /** Without these sessions, which it was made with, it is left out. */
        missingSessionIds: Schema.Array(SessionId),
      }),
    ),
  }),
  /** Nothing changed. */
  Schema.Struct({
    outcome: Schema.Literal("target-moved"),
    targetBranch: Schema.String,
    /** What the batch was combined with. */
    from: Schema.String,
    /** Where the branch is now. */
    target: Schema.String,
  }),
]);
export type MergeNowResult = typeof MergeNowResult.Type;

const Note = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(16_384)));
export const RequestCorrectionInput = Schema.Struct({
  sessionId: SessionId,
  commit: ReviewedCommit,
  instructions: Note,
});
export interface RequestCorrectionInput extends Schema.Schema.Type<typeof RequestCorrectionInput> {}

/** Only for the agent of a batch. */
export const RejectMergeWorkInput = Schema.Struct({
  sessionId: SessionId,
  commit: ReviewedCommit,
  reason: Reason,
});
export interface RejectMergeWorkInput extends Schema.Schema.Type<typeof RejectMergeWorkInput> {}

/** The same note goes to every session. */
export const ReturnMergeWorkInput = Schema.Struct({
  sessions: StartMergeBatchInput.fields.sessions,
  note: Note,
});
export interface ReturnMergeWorkInput extends Schema.Schema.Type<typeof ReturnMergeWorkInput> {}

export const HoldMergeWorkInput = Schema.Struct({
  sessionIds: Schema.Array(SessionId).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  /** False lets batches take the work again. */
  held: Schema.Boolean,
  /** Why it is held. The user sees it wherever the hold is shown. */
  reason: Schema.optionalKey(LandingHoldReason),
});
export interface HoldMergeWorkInput extends Schema.Schema.Type<typeof HoldMergeWorkInput> {}

export const AssignQueueRepairInput = Schema.Struct({
  sessionId: SessionId,
  repairTarget: Schema.optionalKey(Schema.Boolean),
});
export interface AssignQueueRepairInput extends Schema.Schema.Type<typeof AssignQueueRepairInput> {}

export const SetMergeBatchStartInput = Schema.Struct({ start: MergeBatchStart });
export interface SetMergeBatchStartInput extends Schema.Schema.Type<
  typeof SetMergeBatchStartInput
> {}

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
  /** Whether finished work of delegated sessions joins by itself. */
  autoMergeEnabled: Schema.Boolean,
  /** `manual`: no batch starts by itself. */
  batchStart: MergeBatchStart,
  checkCommand: Schema.String,
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      title: Schema.String,
      /** Only `waiting` work can start. */
      status: Schema.Literals([
        "unsettled",
        "waiting",
        "held",
        "in-batch",
        "merging-on-fast-track",
        "returned",
        "failed",
      ]),
      reason: Schema.optionalKey(Schema.String),
      /** Who holds it in the queue. Absent for a landing hold of Project Chat. */
      heldBy: Schema.optionalKey(Schema.Literals(["user", "agent"])),
      commit: Schema.String,
      worktreePath: Schema.String,
      baseBranch: Schema.String,
      queuedAt: Schema.optionalKey(Schema.String),
      /** Whether the session claims that its own checks passed. */
      validationClaimed: Schema.Boolean,
      /** It skips the queue. */
      fastTrack: Schema.optionalKey(Schema.Literal(true)),
      finding: Schema.optionalKey(MergeFinding),
    }),
  ),
  /** When the next batch starts by itself, or what it waits for. Absent if none does. */
  nextBatch: Schema.optionalKey(Schema.String),
  /** What the queue of this repository does now, also for other projects on it. */
  activity: MergeQueue.fields.activity,
  problem: MergeQueue.fields.problem,
  paused: MergeQueue.fields.paused,
  /** What merged on the fast track lately, newest first. */
  fastTracked: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      title: Schema.String,
      targetBranch: Schema.String,
      commit: Schema.optionalKey(Schema.String),
      mergedAt: Schema.String,
    }),
  ),
  lastBatch: Schema.optionalKey(MergeBatchResult),
  /** Whether the calling session may decide. */
  decides: Schema.Boolean,
  stopped: MergeQueue.fields.stopped,
  /** Who works for this queue, and who still works on something that joins it. */
  work: Schema.optionalKey(MergeQueueWork),
  /** The running batch, or else the last one. Others only on request. One without `endedAt` runs. */
  batches: Schema.Array(MergeBatchRecord),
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
  inspect(input: InspectMergeQueueInput): Promise<ManagedMergeQueue>;
  runCommand(input: RunMergeCommandInput): Promise<StartMergeBatchResult>;
  startBatch(input: StartMergeBatchInput): Promise<StartMergeBatchResult>;
  addToBatch(input: AddToMergeBatchInput): Promise<AddToMergeBatchResult>;
  requestCorrection(input: RequestCorrectionInput): Promise<void>;
  rejectWork(input: RejectMergeWorkInput): Promise<void>;
  stopBatch(input: StopMergeBatchInput): Promise<void>;
  hold(input: HoldMergeWorkInput): Promise<void>;
  setBatchStart(input: SetMergeBatchStartInput): Promise<void>;
  assignRepair(input: AssignQueueRepairInput): Promise<void>;
  mergeNow(input: MergeNowInput): Promise<MergeNowResult>;
}
