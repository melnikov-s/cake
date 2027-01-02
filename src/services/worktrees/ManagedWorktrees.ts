import {
  Context,
  type Duration,
  type Effect,
  type FileSystem,
  type Path,
  type Stream,
} from "effect";
import type { Git } from "../git/Git";
import type { LandingQueueWait } from "../../contracts/worktrees/landing-queue";
import type {
  ManagedWorktreeCatalogUpdate,
  MergePublication,
  WorktreeRecord,
} from "../../contracts/worktrees/managed-worktree-data";
import type {
  WorktreeHeadState,
  WorktreeLandOutcome,
  WorktreeLandRequest,
  WorktreeRebaseOutcome,
  WorktreeStatus,
} from "../../contracts/worktrees/worktree-contract";
import type { FailedTests, MergeCheckReport } from "../../contracts/worktrees/merge-queue-history";
import type { CheckPart } from "./check-steps";
import type { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import type { SessionFamilyStorageError } from "../../contracts/storage/session-family-storage-errors";
import type { MergeQueueStorageError } from "../storage/MergeQueueStorage";
import type { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type { MergeCheckProcess, MergeCheckProcesses, WhenUncertain } from "./MergeCheckProcesses";

/** Why a checkout is being removed; configured remove commands receive it as `{removeReason}`. */
export type WorktreeRemoveReason = "discard" | "resolve" | "rollback";

/**
 * A project's configured lifecycle commands, selected by Cake policy. The engine renders and
 * runs them; an absent create or remove command uses the built-in `git worktree` operation.
 */
export interface WorktreeLifecycle {
  /** Checks out the existing `{branchName}` in a new worktree, wherever the tool chooses. */
  readonly createCommand?: string;
  readonly setupCommand?: string;
  readonly removeCommand?: string;
  /** Per-command limit; absent waits indefinitely. */
  readonly timeout?: Duration.Input;
}

/** Fully selected Cake creation request. The engine reserves its branch, materializes the
 * checkout and learns the checkout's real location from Git. */
export interface WorktreeCheckoutPlan {
  readonly projectPath: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly baseCommit: string;
  readonly parentWorktreePath?: string;
  /** The registered project's directory relative to its repository root; empty at the root. */
  readonly projectSubpath: string;
  /** Suggested checkout root for the built-in command and `{checkoutPath}`. */
  readonly checkoutPath: string;
  readonly lifecycle: WorktreeLifecycle;
  /** A checkout for the merge queue, not for a session. */
  readonly mergeBatch?: boolean;
}

/** The last commit of the branch on its new base, or the files in conflict. */
export type BranchReplay =
  | { readonly tip: string }
  | { readonly tip?: undefined; readonly conflicts: ReadonlyArray<string> }
  /** Replaying the commits would lose changes that only a merge commit makes. */
  | { readonly tip?: undefined; readonly conflicts?: undefined };

export type MergeCheckResult =
  | { readonly passed: true; readonly endedAt?: number | undefined }
  | {
      readonly passed: false;
      /** Only `exit` is a verdict on the commit. */
      readonly reason: "exit" | "crash" | "timeout" | "sleep" | "start";
      /** The end of the output of the step that it ended in, and where all of it is. */
      readonly message: string;
      readonly logPath: string;
      /** Absent if no program ended with one that counts, for example at the time limit. */
      readonly exitCode?: number | undefined;
      readonly failedTests?: FailedTests | undefined;
      /** The first error in the output, if Cake recognizes one. */
      readonly error?: string | undefined;
      /** The last line that the command itself printed. */
      readonly lastLine?: string | undefined;
      /** About how long the computer slept, in milliseconds. */
      readonly slept?: number | undefined;
      /** The index of the step that it ended in, if Cake can tell. */
      readonly failedStep?: number | undefined;
      /** What the command wrote into its failure note. */
      readonly failureNote?: string | undefined;
      readonly endedAt?: number | undefined;
    };

/** What a command showed that counts for no batch. */
export type CommandResult = { readonly output: string } & (
  | { readonly passed: true }
  | ({ readonly passed: false } & Pick<
      Extract<MergeCheckResult, { passed: false }>,
      "reason" | "failedTests" | "error"
    >)
);

export interface MergeCheckCommand {
  /** The batch and the run in its history that the output belongs to. */
  readonly batchId: string;
  readonly runId: string;
  readonly script: string;
  readonly timeoutSeconds: number;
  /** Only these steps. A command without steps has one. */
  readonly parts?: ReadonlyArray<CheckPart> | undefined;
  /**
   * Gives the command a file, `CAKE_MERGE_CHECK_FAILURE`, that starts with this text. A command
   * that runs only some tests notes there which ones failed.
   */
  readonly failureNote?: string | undefined;
  /**
   * Sets `CAKE_MERGE_CHECK_RETRY` to 1: the rest passed on this commit, so the command runs only
   * what the note names. A command that ignores it runs everything, which is slower but as good.
   */
  readonly retry?: boolean | undefined;
  /** The checkout is on the commit already, and other steps may run in it. */
  readonly checkedOut?: boolean | undefined;
}

/** What a running check reports about itself. */
export interface MergeCheckObserver {
  /** The check only starts if this succeeds. */
  readonly save: (process: MergeCheckProcess) => Effect.Effect<void, MergeQueueStorageError>;
  /** `commands` are its steps, if Cake can tell them apart, each with its own log. The first one
   * starts at once. */
  readonly started: (
    logs: readonly [string, ...string[]],
    commands: ReadonlyArray<string> | undefined,
  ) => Effect.Effect<void>;
  readonly stepStarted: (index: number, at: number) => Effect.Effect<void>;
  /** The step says something new about itself. Without steps, the whole command is the first one. */
  readonly reported: (index: number, report: MergeCheckReport) => Effect.Effect<void>;
  readonly whenUncertain: WhenUncertain;
}

export type PublishResult =
  | { readonly outcome: "landed" }
  /** The target or the sessions are no longer the ones that were checked. */
  | { readonly outcome: "changed" }
  /** The target has the merge, and already more on top. `recoverBatch` settles it. */
  | { readonly outcome: "unconfirmed" }
  | {
      readonly outcome: "blocked";
      readonly obstacle: "target-branch" | "local-changes" | "git-refused";
      readonly summary: string;
      readonly detail: string;
      /** What the user can do about it, if Cake knows. */
      readonly fix?: string;
    };

/** What lets a batch reach the target. Both are asked for right before Git moves it. */
export interface MergeAuthorization {
  /** Whether the sessions, their sources and their check are still the ones that passed. */
  readonly stands: Effect.Effect<
    boolean,
    ManagedWorktreeError | SessionFamilyStorageError | WorktreeLandingError
  >;
  /** Keeps Auto-merge from being switched while a merge starts, moves the target and is saved. */
  readonly whileSwitchHeld: <A, E>(transition: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

/** Runs what moves the target of a single landing, if that is still allowed at that moment. */
export type LandingPermission = <A, E>(
  transition: Effect.Effect<A, E>,
) => Effect.Effect<A, E | ManagedWorktreeError>;

/** Git work of the merge queue; its policy is in the domain module `mergeQueue`. */
interface MergeBatchesService {
  readonly batchTarget: (
    worktreePath: string,
  ) => Effect.Effect<
    { readonly path: string; readonly branch: string; readonly commit: string },
    ManagedWorktreeError
  >;
  /** Replays a session's new commits onto a commit, in the batch checkout. */
  readonly replayInBatch: (
    batchPath: string,
    source: { readonly worktreePath: string; readonly commit: string },
    onto: string,
  ) => Effect.Effect<BranchReplay, ManagedWorktreeError>;
  /** Puts a change on top of a commit, as one commit of its own. */
  readonly repairBatch: (
    batchPath: string,
    onto: string,
    change: { readonly patch: string } | { readonly from: string; readonly commit: string },
    message: string,
  ) => Effect.Effect<string, ManagedWorktreeError>;
  /** Notes that the agent in this worktree builds its repair on a combined commit. Only what it
   * changes on top counts as its own work. */
  readonly recordCombinedCommit: (
    worktreePath: string,
    commit: string,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  readonly batchChanges: (
    batchPath: string,
    from: string,
    to: string,
  ) => Effect.Effect<string, ManagedWorktreeError>;
  /** Puts the checkout on a commit, before several checks of these steps start in it. */
  readonly checkOutBatch: (
    batchPath: string,
    commit: string,
    parts: ReadonlyArray<CheckPart>,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  /** The check goes on if this is interrupted. Only `stopCheck` ends it. */
  readonly checkBatch: (
    batchPath: string,
    commit: string,
    command: MergeCheckCommand,
    observer: MergeCheckObserver,
  ) => Effect.Effect<MergeCheckResult, ManagedWorktreeError>;
  /** The same for a check that an earlier Cake started. Undefined if it has no certain result. */
  readonly resumeCheck: (
    process: MergeCheckProcess,
    command: MergeCheckCommand,
    observer: MergeCheckObserver,
  ) => Effect.Effect<MergeCheckResult | undefined, ManagedWorktreeError>;
  readonly stopCheck: (
    process: MergeCheckProcess,
    whenUncertain: WhenUncertain,
  ) => Effect.Effect<void>;
  readonly isComputerAwake: MergeCheckProcesses["Service"]["isComputerAwake"];
  /** Deletes the logs of batches that the history does not have any more. */
  readonly keepCheckLogs: MergeCheckProcesses["Service"]["keepLogs"];
  /** Runs a command that counts for no batch. It ends together with this. */
  readonly runInBatch: (
    batchPath: string,
    commit: string,
    command: Pick<MergeCheckCommand, "script" | "timeoutSeconds">,
  ) => Effect.Effect<CommandResult, ManagedWorktreeError>;
  /** Runs a command in a project's own checkout, if it is on this branch. It ends with this. */
  readonly runAfterMerge: (request: {
    readonly projectPath: string;
    readonly targetBranch: string;
    readonly script: string;
    readonly timeoutSeconds: number;
  }) => Effect.Effect<CommandResult, ManagedWorktreeError>;
  /** Moves the target to exactly the checked commit and writes every receipt at once.
   * A failure keeps the publication for `recoverBatch`. */
  readonly publishBatch: (
    batchPath: string,
    publication: MergePublication,
    authorization: MergeAuthorization,
  ) => Effect.Effect<PublishResult, ManagedWorktreeError>;
  /** Finishes or undoes an interrupted publication. Fails, and keeps it, if it can do neither. */
  readonly recoverBatch: (
    batchPath: string,
    authorization: MergeAuthorization,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  /** Removes the checkout and its record, unless a publication still needs them. */
  readonly discardBatch: (
    batchPath: string,
    lifecycle: WorktreeLifecycle,
  ) => Effect.Effect<void, ManagedWorktreeError>;
}

export interface ManagedWorktreesService extends MergeBatchesService {
  readonly records: () => Effect.Effect<ReadonlyArray<WorktreeRecord>, ManagedWorktreeError>;
  readonly observeLandingQueue: () => Stream.Stream<ReadonlyArray<LandingQueueWait>>;
  readonly observe: () => Stream.Stream<ManagedWorktreeCatalogUpdate, ManagedWorktreeError>;
  /** Runs the domain planner with this engine's Git/filesystem/path capabilities under its
   * repository lock and reserves the planned branch there. Checkout and setup commands run
   * outside the lock. Background setup, when requested, remains owned by this Service's Scope. */
  readonly createCheckout: (
    projectPath: string,
    prepare: (
      repository: string,
      registeredProjectPath: string,
      records: ReadonlyArray<WorktreeRecord>,
    ) => Effect.Effect<
      WorktreeCheckoutPlan,
      ManagedWorktreeError,
      Git | FileSystem.FileSystem | Path.Path
    >,
    backgroundSetup: boolean,
    baseWorktreePath?: string,
  ) => Effect.Effect<WorktreeRecord, ManagedWorktreeError>;
  /** Blocks runtime acquisition and turns until deferred setup has completed. */
  readonly awaitSetup: (worktreePath: string) => Effect.Effect<void, ManagedWorktreeError>;
  readonly status: (
    worktreePath: string,
  ) => Effect.Effect<WorktreeStatus | undefined, ManagedWorktreeError>;
  /** Undefined unless the path is an active or landed managed checkout. */
  readonly headState: (
    worktreePath: string,
  ) => Effect.Effect<WorktreeHeadState | undefined, ManagedWorktreeError>;
  /** Reserves FIFO landing order without waiting or blocking source preparation. */
  readonly prepareLanding: (
    worktreePath: string,
    operationId: string,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  /** Drops admission only; retains Git work, proposals and durable recovery intent. */
  readonly releaseLanding: (
    worktreePath: string,
    operationId: string,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  readonly setResolveAfterLanding: (
    worktreePath: string,
    enabled: boolean,
    automaticOperationId?: string,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  readonly land: (
    worktreePath: string,
    operationId: string,
    request: WorktreeLandRequest,
    /** Source preparation runs first; only ready entries wait for their landing turn. */
    onProgress?: (phase: "queued" | "landing") => Effect.Effect<void>,
    /** Runs before Git starts, and again if readiness carries over to a rebased HEAD. */
    authorize?: Effect.Effect<void, ManagedWorktreeError>,
    whilePermitted?: LandingPermission,
  ) => Effect.Effect<WorktreeLandOutcome, ManagedWorktreeError>;
  readonly cancelLanding: (
    worktreePath: string,
    operationId: string,
    onlyIfQueued?: boolean,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  readonly rebase: (
    worktreePath: string,
  ) => Effect.Effect<WorktreeRebaseOutcome, ManagedWorktreeError>;
  /** Removes the checkout, branch and record of an unfinished creation, whichever of them exist.
   * Only for a branch that nobody has worked on. */
  readonly undoCreation: (
    projectPath: string,
    branch: string,
    lifecycle: WorktreeLifecycle,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  readonly discard: (
    worktreePath: string,
    keepBranch: boolean,
    lifecycle: WorktreeLifecycle,
  ) => Effect.Effect<void, ManagedWorktreeError>;
  /**
   * Deletes the checkout of a resolved Working Directory if its branch has everything in it. The
   * branch goes too only if its work is proven to be merged. Fails, with the reason, if the
   * checkout is kept. Returns whether it was retired.
   */
  readonly cleanupResolved: <R = never, R2 = never>(
    worktreePath: string,
    options: {
      readonly lifecycle: WorktreeLifecycle;
      /** Runs before an existing checkout is removed. Its failure keeps the checkout. */
      readonly beforeRemoval?: Effect.Effect<void, ManagedWorktreeError, R2>;
      /** Owner/process admission, run under the same checkout lock as removal, before and after
       * the last check of the files. */
      readonly admit?: Effect.Effect<void, ManagedWorktreeError, R>;
    },
  ) => Effect.Effect<boolean, ManagedWorktreeError, R | R2>;
  /** Same Git and dependency checks as retirement, without writing metadata or removing anything. */
  readonly inspectResolvedCleanup: (
    worktreePath: string,
  ) => Effect.Effect<boolean, ManagedWorktreeError>;
  readonly restoreResolved: (
    worktreePath: string,
    lifecycle: WorktreeLifecycle,
  ) => Effect.Effect<WorktreeRecord | undefined, ManagedWorktreeError>;
  /** Equal for all projects and worktrees of one repository. */
  readonly repositoryIdentity: (projectPath: string) => Effect.Effect<string, ManagedWorktreeError>;
  readonly proposeSquashMessage: (input: {
    readonly workspacePath: string;
    readonly subject: string;
    readonly body?: string;
  }) => Effect.Effect<void, ManagedWorktreeError>;
}

/** Native Managed Worktree engine; Cake policy is exposed by the domain module. */
export class ManagedWorktrees extends Context.Service<ManagedWorktrees, ManagedWorktreesService>()(
  "cake/services/worktrees/ManagedWorktrees",
) {}
