import { Clock, Context, Effect, FiberMap, Layer, Stream, SubscriptionRef } from "effect";
import { makeLandingPhaseRecorder } from "../diagnostics/landing-phase-diagnostics";
import type {
  AutoMergeRequest,
  MergeQueue,
  ProjectAutoMerge,
} from "../../contracts/worktrees/auto-merge";
import type { WorktreeLandingOperation } from "../../contracts/worktrees/worktree-landing-data";

/** One repository's batch in this app run. Which sessions wait is in their declarations. */
export interface MergeBatchState {
  /** "Start now" was pressed: the next batch does not wait for its timer. */
  readonly startNow?: boolean;
  readonly running?: {
    readonly requestIds: ReadonlySet<string>;
    readonly activity: NonNullable<MergeQueue["activity"]>;
    /** Why the checked batch cannot merge yet. */
    readonly blocked?: MergeQueue["problem"];
  };
  /** The last batch ended without a verdict on these. Their timer does not start another one. */
  readonly stopped?: {
    readonly requestIds: ReadonlySet<string>;
    readonly problem: NonNullable<MergeQueue["problem"]>;
  };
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
  /** By repository identity. */
  readonly mergeBatches?: ReadonlyMap<string, MergeBatchState>;
  readonly mergeQueues?: ReadonlyArray<MergeQueue>;
  /** Current-run repair checkpoints keyed by immutable declaration ID. No restart replay. */
  readonly autoMergeRepairProgress?: ReadonlyMap<string, string>;
}

export interface WorktreeLandingCoordinatorService {
  readonly state: SubscriptionRef.SubscriptionRef<WorktreeLandingCoordinatorState>;
  readonly fibers: FiberMap.FiberMap<string>;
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
    const fibers = yield* FiberMap.make<string>();
    return WorktreeLandingCoordinator.of({ state, fibers });
  }),
);
