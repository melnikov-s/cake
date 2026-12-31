import type { SessionFamilyStorageError } from "../../contracts/storage/session-family-storage-errors";
import type { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { Clock, Context, Effect, FiberMap, Layer, Stream, SubscriptionRef } from "effect";
import { makeLandingPhaseRecorder } from "../diagnostics/landing-phase-diagnostics";
import type {
  AutoMergeRequest,
  MergeQueue,
  ProjectAutoMerge,
} from "../../contracts/worktrees/auto-merge";
import type { FailedTests } from "../../contracts/worktrees/merge-queue-history";
import type { MergeAgentRun, MergeQueueWork } from "../../contracts/worktrees/merge-queue-work";
import type {
  MergeBatchResult,
  MergeFinding,
  MergeRecheck,
  MergeRepair,
} from "../../contracts/worktrees/merge-manager";
import type { SessionFastTrack } from "../../contracts/worktrees/fast-track";
import type { SessionLandingHold } from "../../contracts/worktrees/worktree-operation-data";
import type {
  WorktreeLandingError,
  WorktreeLandingOperation,
} from "../../contracts/worktrees/worktree-landing-data";

type LandingWorkerError = ManagedWorktreeError | SessionFamilyStorageError | WorktreeLandingError;

/** The user merges without the complete check, onto exactly this commit of the target. */
export interface MergeNow {
  /** Where the user asked for it. */
  readonly by: "user" | "project-chat" | "manager";
  readonly target: string;
  /** Sessions that merge although they are on hold. */
  readonly heldSessionIds: ReadonlyArray<string>;
}
/** Who chose what is in a batch. */
export type BatchStarter =
  | { readonly by: "timer" }
  | { readonly by: "user" }
  /** Chosen sessions instead of everything that waits. */
  | {
      readonly by: "user" | "project-chat";
      readonly mergeNow?: MergeNow;
      readonly batchId: string;
      readonly requestIds: ReadonlySet<string>;
    }
  | {
      readonly by: "manager";
      readonly repair?: MergeRepair;
      readonly diagnostic?: { readonly command: string; readonly branch: string };
      readonly batchId: string;
      readonly projectPath: string;
      readonly managerSessionId: string;
      readonly requestIds: ReadonlySet<string>;
    };
/** What somebody chose for one batch. */
export type BatchSelection = Extract<BatchStarter, { requestIds: ReadonlySet<string> }>;
/** What a merge manager chose for one batch. */
export type ManagerSelection = Extract<BatchStarter, { by: "manager" }>;

/** What the checks of a batch showed about one commit, for one project's command. */
export interface CheckedCommit {
  readonly projectPath: string;
  readonly script: string;
  readonly commit: string;
  /** Where the target was. After it moved, no result may be taken over from this commit. */
  readonly target: string;
  /**
   * Each step of the command. `decided`: it counts here only because the agent decided so, and its
   * real result is for another commit. `failed` also if only a part of the step ran and failed.
   */
  readonly steps: ReadonlyArray<{
    readonly command: string;
    readonly result: "passed" | "failed" | "not-run" | "decided";
  }>;
}
/** What the agent of a batch decided next. It can only choose from the batch's own work. */
export type BatchAgentDecision =
  | {
      readonly kind: "go-on";
      readonly requestIds: ReadonlySet<string>;
      readonly repair?: MergeRepair;
      /** Without one, the complete check runs. */
      readonly recheck?: MergeRecheck;
    }
  | {
      readonly kind: "run";
      readonly id: string;
      readonly requestIds: ReadonlySet<string>;
      readonly command: string;
    }
  | {
      readonly kind: "stop";
      readonly reason: string;
      /** The target fails the same way alone, so the batch only pauses. */
      readonly onTarget?: TargetFailure;
    };
/** What the target branch fails without the batch, at one commit. */
export interface TargetFailure {
  readonly branch: string;
  readonly target: string;
  readonly command: string;
  /** Those that failed in the batch too. */
  readonly failedTests?: FailedTests | undefined;
  readonly error?: string | undefined;
}
/** What a run on the target alone says about the failure of the batch. */
export type TargetRun = { readonly failure: TargetFailure } | { readonly refusal: string };
/** The session that repairs a batch whose check failed. It decides about this batch only. */
export interface BatchAgent {
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly projectPath: string;
  readonly since: number;
  readonly task: string;
  readonly checkId?: string;
  /** The target and the combined commit, without a repair, that it was last told of. */
  readonly target: string;
  readonly combined: string;
  /** The sessions in that commit. */
  readonly requestIds: ReadonlySet<string>;
  readonly checked: ReadonlyArray<CheckedCommit>;
  /** Cake waits for a decision. While it carries one out, only `stop` is taken. */
  readonly deciding: boolean;
  readonly decision?: BatchAgentDecision;
  /** What Cake runs for it now, until it writes the result to it. */
  readonly run?: MergeAgentRun;
  /** Since when its session does nothing although Cake waits for it. */
  readonly idleSince?: number;
}

/** One repository's batch in this app run. Which sessions wait is in their declarations. */
export interface MergeBatchState {
  /** The user started everything: the next batch does not wait for its timer. */
  readonly startNow?: boolean;
  /** The next batch. */
  readonly selected?: BatchSelection;
  /** Waiting work that merges now, also beside a running batch. */
  readonly now?: BatchSelection & { readonly mergeNow: MergeNow };
  /** What Cake found in batches of a merge manager, by declaration. The manager acts on it. */
  readonly findings?: ReadonlyMap<string, MergeFinding>;
  /** How the last batch of each project's merge manager ended. */
  readonly results?: ReadonlyMap<string, MergeBatchResult>;
  readonly running?: {
    readonly batchId: string;
    readonly requestIds: ReadonlySet<string>;
    readonly activity: NonNullable<MergeQueue["activity"]>;
    /** Why the checked batch cannot merge yet. */
    readonly blocked?: MergeQueue["problem"];
    /** Somebody stopped it. No work of it is eligible any more, so it ends by itself. */
    readonly stoppedBy?: "user" | "agent";
    /** Set once and never taken back. What checks and decides ends, and `combined` merges. */
    readonly mergeNow?: MergeNow;
    /** Where the target was when the work was combined. */
    readonly target?: string;
    readonly agent?: BatchAgent;
    /** Waiting work that somebody adds to it. The batch takes it before it checks or merges again. */
    readonly adding?: ReadonlyMap<string, "user" | "agent">;
    /** Why it did not take work that somebody wanted to add, by declaration. */
    readonly notAdded?: ReadonlyMap<string, string>;
    /** Nothing of it is left to check or merge, so it takes nothing any more. */
    readonly ending?: true;
    /** What its agent ran on the target alone since the last failure, by the ID of the run. */
    readonly targetRuns?: ReadonlyMap<string, TargetRun>;
  };
  /** The last batch ended without a verdict on these. Their timer does not start another one. */
  readonly stopped?: {
    readonly requestIds: ReadonlySet<string>;
    readonly problem: NonNullable<MergeQueue["problem"]>;
    /** Where the target was. The same problem at another commit is another stop. */
    readonly target?: string | undefined;
    readonly managerSessionId?: string;
    /** The session that Cake gave the batch. */
    readonly agentSessionId?: string | undefined;
    /** On purpose, so there is nothing to repair. */
    readonly by?: "user" | "agent";
  };
  /** Stopped work that Project Chat started again. The next batch does not wait for anything. */
  readonly restarted?: ReadonlySet<string>;
  /** Since when the sessions that repair the target do nothing, by session and assignment. */
  readonly idleRepairs?: ReadonlyMap<string, number>;
  /** An interrupted merge that Cake can neither finish nor undo. It tries again on every pass, and
   * nothing else merges before. */
  readonly unfinished?: {
    readonly projectPaths: ReadonlyArray<string>;
    readonly problem: NonNullable<MergeQueue["problem"]>;
  };
}

export interface WorktreeLandingCoordinatorState {
  readonly operations: ReadonlyMap<string, WorktreeLandingOperation>;
  readonly autoMergeProjects?: ReadonlyArray<ProjectAutoMerge>;
  readonly autoMergeRunId?: string;
  readonly autoMergeRequests?: ReadonlyArray<AutoMergeRequest>;
  readonly landingHolds?: ReadonlyArray<SessionLandingHold>;
  readonly fastTracks?: ReadonlyArray<SessionFastTrack>;
  /** By repository identity. */
  readonly mergeBatches?: ReadonlyMap<string, MergeBatchState>;
  readonly mergeQueues?: ReadonlyArray<MergeQueue>;
  /** Sessions whose queued work nothing will merge until somebody acts, with the reason. */
  readonly stoppedWork?: ReadonlyMap<string, string>;
  /** Sessions whose queued work waits until somebody starts it: always, or because somebody stopped it. */
  readonly waitsForUser?: ReadonlyMap<string, "waits-for-start" | "stopped">;
  readonly mergeQueueWork?: ReadonlyArray<MergeQueueWork>;
  /** Current-run repair checkpoints keyed by immutable declaration ID. No restart replay. */
  readonly autoMergeRepairProgress?: ReadonlyMap<string, string>;
}

/** Compare only successive complete passes. The coordinator owns this history, not
 * the persisted queue, and no clock tick or free-form hold text is part of the key. */
export interface QueueDecision extends Pick<
  MergeQueue,
  "startsAt" | "triggerSessions" | "workingSessions" | "readySessions"
> {
  readonly sessionId: string;
  readonly turnId: string;
  readonly reason: string;
  readonly batchId?: string;
  readonly phase?: string;
}

export interface WorktreeLandingCoordinatorService {
  readonly recordQueue: (decisions: readonly QueueDecision[]) => Effect.Effect<void>;
  readonly state: SubscriptionRef.SubscriptionRef<WorktreeLandingCoordinatorState>;
  readonly fibers: FiberMap.FiberMap<string, void, LandingWorkerError>;
}

/** Process-scoped transient owner for authoritative Managed Worktree landing workflows. */
export class WorktreeLandingCoordinator extends Context.Service<
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorService
>()("cake/services/worktrees/WorktreeLandingCoordinator") {}

export const WorktreeLandingCoordinatorLive = Layer.effect(
  WorktreeLandingCoordinator,
  Effect.gen(function* () {
    const runId = crypto.randomUUID();
    const state = yield* SubscriptionRef.make<WorktreeLandingCoordinatorState>({
      operations: new Map(),
      autoMergeProjects: [],
      autoMergeRunId: runId,
    });
    const recordPhases = makeLandingPhaseRecorder();
    yield* SubscriptionRef.changes(state).pipe(
      Stream.runForEach((snapshot) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          for (const record of recordPhases(snapshot.operations, now))
            yield* Effect.logInfo("Cake landing phase", record);
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    const fibers = yield* FiberMap.make<string, void, LandingWorkerError>();
    let previous = new Map<string, QueueDecision>();
    const recordQueue = Effect.fnUntraced(function* (decisions: readonly QueueDecision[]) {
      if (!decisions.length && !previous.size) return;
      const next = new Map(decisions.map((item) => [item.turnId, item]));
      for (const item of decisions) {
        if (JSON.stringify(previous.get(item.turnId)) !== JSON.stringify(item))
          yield* Effect.logInfo("Merge queue decision", item);
      }
      previous = next;
    });
    return WorktreeLandingCoordinator.of({ state, fibers, recordQueue });
  }),
);
