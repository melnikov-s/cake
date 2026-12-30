import { observable, Store, untracked } from "r-state-tree";
import type { WorktreeLandingOperation } from "../../contracts/worktrees/worktree-landing-data";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import type {
  WorktreeLandRequest,
  WorktreeStatus,
} from "../../contracts/worktrees/worktree-contract";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import type { WorkingDirectoryRetirementWorkflow } from "./WorkingDirectoryRetirementStore";

export interface WorktreeStoreProps {
  workspacePath(): string | undefined;
  sessionId(): string | undefined;
  enabled(): boolean;
  isStreaming(): boolean;
  operation(): typeof WorktreeLandingOperation.Encoded | undefined;
  onMergeAndResolveStarted(operationId: string): void;
  /**
   * Presents one landing outcome. Every session view sharing a Working Directory observes the
   * same operation, so presentation must be keyed by `operationId`, not by the calling Store.
   */
  onLanded(record: WorktreeRecord, result: WorktreeLandedResult): Promise<void> | void;
  onDiscarded(record: WorktreeRecord): Promise<void> | void;
  retirement: WorkingDirectoryRetirementWorkflow;
  onResolveWorkspace(
    workspacePath: string,
    options: { initiatingSessionId: string; workingDirectoryRetired?: boolean },
  ): Promise<void> | void;
}

export interface WorktreeLandedResult {
  readonly operationId: string;
  readonly resolved: boolean;
  /** This window started Merge & resolve while its initiating session was viewed. */
  readonly manualResolution?: boolean;
  /** Sessions main committed as resolved by this landing, when it reported them. */
  readonly resolvedSessionIds?: readonly string[];
}

/** Owns window-local Managed Worktree action and progress presentation. */
export class WorktreeStore extends Store<WorktreeStoreProps> {
  get managedWorktrees() {
    return ClientContext.consume(this)!.managedWorktrees;
  }

  status: WorktreeStatus | undefined;
  phase:
    | "idle"
    | "paused"
    | "committing"
    | "waiting"
    | "landing"
    | "rebasing"
    | "proposing"
    | "resolving"
    | "resolving-rebase"
    | "validating"
    | "resolving-session"
    | "discarding" = "idle";
  error: string | undefined;
  stalled = false;

  private operationId: string | undefined;
  private startedLandingOperationId: string | undefined;
  private startedResolveAfterLanding = false;
  private startedResolutionWhileViewed = false;
  private readonly refreshingWorkspacePaths = observable(new Set<string>());
  private readonly refreshAgainWorkspacePaths = observable(new Set<string>());
  private observedWorkspacePath: string | undefined;
  private presentedOperationId: string | undefined;
  private completedOperationId: string | undefined;

  constructor(props: WorktreeStore["props"]) {
    super(props);
    this.reaction(
      () => {
        const operation = this.props.operation();
        if (!operation) return undefined;
        const {
          operationId,
          phase,
          error,
          cleanupFailures,
          resolvedSessionIds,
          resolveAfterLanding,
        } = operation;
        return {
          operationId,
          phase,
          error,
          cleanupFailures,
          resolvedSessionIds,
          resolveAfterLanding,
        };
      },
      (operation, previous) => {
        if (
          operation &&
          previous &&
          operation.operationId === previous.operationId &&
          operation.phase === previous.phase
        ) {
          const current = this.props.operation();
          if (current) this.applyOperationPresentation(current);
          if (
            (operation.phase !== "landed" && operation.phase !== "complete") ||
            this.completedOperationId === operation.operationId
          )
            return;
        }
        if (!operation && previous) this.forgetOperation(previous.operationId);
        const workspacePath = this.props.workspacePath();
        if (workspacePath) void this.refresh(workspacePath);
      },
    );
    this.reaction(
      () => this.props.isStreaming(),
      (streaming, previousStreaming) => {
        const workspacePath = this.props.workspacePath();
        if (previousStreaming && !streaming && workspacePath) void this.refresh(workspacePath);
      },
    );
    this.reaction(
      () => this.props.workspacePath(),
      (workspacePath) => {
        if (workspacePath) this.observeWorkspace(workspacePath);
      },
    );
    this.effect(() => {
      const workspacePath = this.props.workspacePath();
      if (this.props.enabled() && workspacePath) void this.refresh(workspacePath);
    });
  }

  /** Cake dropped the operation, so its last phase must not keep the controls paused or busy. */
  private forgetOperation(operationId: string) {
    if (
      this.operationId !== operationId ||
      // Another merge starts in its place.
      (this.startedLandingOperationId && this.startedLandingOperationId !== operationId)
    )
      return;
    this.operationId = undefined;
    this.startedLandingOperationId = undefined;
    this.startedResolveAfterLanding = false;
    this.stalled = false;
    if (this.phase !== "discarding" && this.phase !== "resolving-session") this.phase = "idle";
  }

  private get shouldRefresh() {
    return this.props.enabled() || this.isBusy || this.props.operation() !== undefined;
  }

  get isBusy() {
    return this.phase !== "idle" && this.phase !== "paused";
  }

  /** True only when main has authoritatively placed this operation behind another landing. */
  get isQueued() {
    const operation = this.props.operation();
    return (
      this.phase === "waiting" &&
      this.operationId !== undefined &&
      ((operation?.phase === "queued" && operation.operationId === this.operationId) ||
        (this.status?.landingState === "queued" &&
          this.status.landingOperationId === this.operationId))
    );
  }

  get queuedStatus() {
    if (!this.isQueued) return undefined;
    const queue = this.props.operation()?.queue;
    if (!queue) return "Waiting for landing admission. This merge will start automatically.";
    const phase = queue.blockingPhase;
    const reason =
      phase === "resolving" || phase === "resolving-rebase"
        ? "waiting for conflict resolution"
        : phase === "stalled"
          ? "paused; owner action needed"
          : phase === "committing"
            ? "waiting for a commit"
            : phase === "proposing"
              ? "waiting for a squash message"
              : phase === "landing"
                ? "preparing or running Git"
                : "waiting for owner progress";
    return `Queued #${queue.position} behind landing ${queue.blockingOperationId.slice(0, 8)}${queue.blockingSessionId ? ` (session ${queue.blockingSessionId.slice(0, 8)})` : ""} — ${reason}.`;
  }

  get promptConfirmation() {
    const operation = this.props.operation();
    const confirmation = operation?.promptConfirmation;
    return this.props.enabled() &&
      operation?.sessionId === this.props.sessionId() &&
      operation?.confirmAgentPrompts &&
      operation.phase === "stalled" &&
      confirmation &&
      !confirmation.decision
      ? confirmation
      : undefined;
  }

  confirmingPrompt = false;

  async confirmAgentPrompt(decision: "run" | "cancel" | "tool-prune") {
    const operation = this.props.operation();
    const confirmation = this.promptConfirmation;
    if (!operation || !confirmation || this.confirmingPrompt) return false;
    this.confirmingPrompt = true;
    this.error = undefined;
    try {
      await this.managedWorktrees.confirmAgentPrompt({
        workspacePath: operation.workspacePath,
        operationId: operation.operationId,
        confirmationId: confirmation.id,
        decision,
      });
      return true;
    } catch (error) {
      this.error = describeError(error).message;
      return false;
    } finally {
      this.confirmingPrompt = false;
    }
  }

  /** Presentation only: main also verifies that the automatic worker has exited. */
  get canReplaceAutomaticPause() {
    const operation = this.props.operation();
    return (
      this.stalled &&
      operation?.automatic === true &&
      operation.phase === "stalled" &&
      !operation.cancellationRequested
    );
  }

  get canRetryLanding() {
    return this.stalled && !this.props.operation()?.automatic;
  }

  get pausedStatus() {
    if (!this.stalled) return undefined;
    const operation = this.props.operation();
    if (operation?.automatic)
      return operation.pauseReason === "clean-rebase" ||
        (this.status && !this.status.dirtyCount && !this.status.merging && !this.status.rebasing)
        ? "Auto-merge paused — fresh validation required."
        : "Auto-merge paused — conflict repair and fresh validation required.";
    if (operation?.error) return `Paused — ${operation.error}`;
    if (operation?.pauseReason === "commit") return "Paused — commit required.";
    if (operation?.pauseReason === "squash-message") return "Paused — squash message required.";
    return "Paused — conflict repair required.";
  }

  get isRebaseOperation() {
    return this.props.operation()?.kind === "rebase" || this.phase === "resolving-rebase";
  }

  get isSessionRunning() {
    return this.props.isStreaming();
  }

  /** Facts about the previous checkout must not outlive it, even before the next one is read. */
  private observeWorkspace(workspacePath: string) {
    if (workspacePath === this.observedWorkspacePath) return;
    this.observedWorkspacePath = workspacePath;
    this.status = undefined;
    this.phase = "idle";
    this.operationId = undefined;
    this.startedLandingOperationId = undefined;
    this.startedResolveAfterLanding = false;
    this.stalled = false;
    this.error = undefined;
    this.completedOperationId = undefined;
    this.presentedOperationId = undefined;
  }

  async refresh(requestedWorkspacePath?: string) {
    if (this.signal.aborted || !this.shouldRefresh) return;
    const workspacePath = requestedWorkspacePath ?? this.props.workspacePath();
    const sessionId = this.props.sessionId();
    if (!workspacePath || !sessionId) return;
    // The mounted refresh effect depends on workspace demand, not its own request guard.
    if (untracked(() => this.refreshingWorkspacePaths.has(workspacePath))) {
      this.refreshAgainWorkspacePaths.add(workspacePath);
      return;
    }
    this.observeWorkspace(workspacePath);
    this.refreshingWorkspacePaths.add(workspacePath);
    try {
      const snapshot = await this.managedWorktrees.landing(
        { workspacePath, sessionId },
        { signal: this.signal },
      );
      if (this.signal.aborted || this.props.workspacePath() !== workspacePath) return;
      const operation = this.props.operation();
      // Merge-and-resolve retires the worktree before publishing its terminal operation.
      // Retain the last status long enough to present that successful completion.
      if (snapshot.status || operation?.phase !== "landed") this.status = snapshot.status;
      else if (this.status)
        // A retired checkout has no new commits to land. Keep its identity for the
        // completion notice, not the pre-landing ahead count or another merge action.
        this.status = { ...this.status, aheadCount: 0 };
      if (operation) await this.applyOperation(operation, workspacePath);
    } catch {
      // Transient Git or transport failures surface through the next projected operation or intent.
    } finally {
      this.refreshingWorkspacePaths.delete(workspacePath);
      const refreshAgain = this.refreshAgainWorkspacePaths.delete(workspacePath);
      // An operation projection can advance while its preceding status RPC is in flight.
      // Drain coalesced demand only while its owning Store is still alive.
      if (!this.signal.aborted && refreshAgain && this.props.workspacePath() === workspacePath)
        void this.refresh(workspacePath);
    }
  }

  async commitAndMerge(allowDirtyTarget = false, resolveAfterLanding = false): Promise<void> {
    this.assertCanStart(true);
    const workspacePath = this.requiredWorkspacePath();
    const sessionId = this.requiredSessionId();
    this.phase = (this.status?.dirtyCount ?? 0) > 0 ? "committing" : "landing";
    this.stalled = false;
    this.error = undefined;
    const operationId = crypto.randomUUID();
    this.startedLandingOperationId = operationId;
    this.startedResolveAfterLanding = resolveAfterLanding;
    this.startedResolutionWhileViewed = resolveAfterLanding && this.props.enabled();
    if (resolveAfterLanding) this.props.onMergeAndResolveStarted(operationId);
    try {
      const operation = await this.managedWorktrees.startLanding({
        confirmAgentPrompts: true,
        operationId,
        workspacePath,
        sessionId,
        strategy: "preserve",
        allowDirtyTarget,
        commitBeforeLanding: true,
        resolveAfterLanding,
      });
      if (resolveAfterLanding) this.props.onMergeAndResolveStarted(operation.operationId);
      this.startedLandingOperationId = operation.operationId;
      this.applyOperationPresentation(operation);
      await this.refresh(workspacePath);
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  async land(request: WorktreeLandRequest = { strategy: "preserve" }): Promise<void> {
    this.assertCanStart();
    const workspacePath = this.requiredWorkspacePath();
    const sessionId = this.requiredSessionId();
    this.phase = "landing";
    this.stalled = false;
    this.error = undefined;
    const operationId = crypto.randomUUID();
    this.startedLandingOperationId = operationId;
    this.startedResolveAfterLanding = false;
    try {
      const operation = await this.managedWorktrees.startLanding({
        confirmAgentPrompts: true,
        operationId,
        workspacePath,
        sessionId,
        strategy: request.strategy,
        allowDirtyTarget: request.allowDirtyTarget === true,
        commitBeforeLanding: false,
        resolveAfterLanding: false,
      });
      this.startedLandingOperationId = operation.operationId;
      this.applyOperationPresentation(operation);
      await this.refresh(workspacePath);
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  async rebase(): Promise<void> {
    this.assertCanStart();
    const workspacePath = this.requiredWorkspacePath();
    const sessionId = this.requiredSessionId();
    this.phase = "rebasing";
    this.stalled = false;
    this.error = undefined;
    try {
      const operation = await this.managedWorktrees.startRebase({
        confirmAgentPrompts: true,
        operationId: crypto.randomUUID(),
        workspacePath,
        sessionId,
      });
      this.applyOperationPresentation(operation);
      // The rebase can complete before this RPC response arrives. Reconcile after
      // applying the accepted operation so that response cannot overwrite a
      // terminal projection and leave the controls stuck in "rebasing".
      await this.refresh(workspacePath);
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  async retryLanding() {
    if (!this.canRetryLanding) return;
    const workspacePath = this.requiredWorkspacePath();
    const sessionId = this.requiredSessionId();
    this.stalled = false;
    this.error = undefined;
    try {
      const operation = await this.managedWorktrees.retryLanding({
        confirmAgentPrompts: true,
        operationId: crypto.randomUUID(),
        workspacePath,
        sessionId,
      });
      this.applyOperationPresentation(operation);
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  async cancelLanding() {
    if (!this.operationId || (!this.isQueued && !this.stalled)) return;
    const workspacePath = this.requiredWorkspacePath();
    const operationId = this.operationId;
    try {
      await this.managedWorktrees.cancelLanding({
        operationId,
        workspacePath,
        intent: "cancel",
      });
      if (this.operationId !== operationId) return;
      this.operationId = undefined;
      this.startedLandingOperationId = undefined;
      this.startedResolveAfterLanding = false;
      this.phase = "idle";
      this.stalled = false;
    } catch (error) {
      await this.refresh(workspacePath);
      if (!this.signal.aborted) this.error = describeError(error).message;
      throw error;
    }
  }

  async resolve() {
    const workspacePath = this.requiredWorkspacePath();
    const initiatingSessionId = this.requiredSessionId();
    if (this.isBusy || this.stalled)
      throw new Error("A worktree operation is already in progress.");
    this.phase = "resolving-session";
    this.error = undefined;
    try {
      await this.props.onResolveWorkspace(workspacePath, { initiatingSessionId });
      if (!this.signal.aborted) this.phase = "idle";
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  async discard(keepUnmergedBranch: boolean, resolve = false) {
    const workspacePath = this.requiredWorkspacePath();
    if (this.isBusy || this.stalled)
      throw new Error("A worktree operation is already in progress.");
    const record = this.status?.record;
    this.phase = "discarding";
    this.error = undefined;
    try {
      if (!(await this.props.retirement.prepare([workspacePath]))) {
        if (!this.signal.aborted) this.phase = "idle";
        return;
      }
      if (this.signal.aborted) return;
      await this.managedWorktrees.discard({
        operationId: crypto.randomUUID(),
        workspacePath,
        keepBranch: keepUnmergedBranch,
      });
      if (this.signal.aborted || this.props.workspacePath() !== workspacePath) return;
      this.status = undefined;
      this.phase = "idle";
      this.stalled = false;
      if (record) await this.props.onDiscarded({ ...record, state: "discarded" });
      if (resolve)
        await this.props.onResolveWorkspace(workspacePath, {
          initiatingSessionId: this.requiredSessionId(),
          workingDirectoryRetired: true,
        });
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  private async applyOperation(
    operation: typeof WorktreeLandingOperation.Encoded | undefined,
    workspacePath: string,
  ) {
    if (!operation) {
      if (
        this.status?.record.state === "landed" &&
        this.status.aheadCount === 0 &&
        this.startedLandingOperationId
      ) {
        await this.finishLanded(workspacePath, {
          operationId: this.startedLandingOperationId,
          resolved: this.startedResolveAfterLanding,
        });
        return;
      }
      // A snapshot requested concurrently with start may predate main's accepted operation.
      // A previously landed worktree remains landed while its additional commits are in flight,
      // so only an ahead count of zero can independently prove completion.
      if (this.startedLandingOperationId) return;
      if (this.phase !== "discarding" && this.phase !== "resolving-session") this.phase = "idle";
      this.operationId = undefined;
      this.stalled = false;
      return;
    }
    this.applyOperationPresentation(operation);
    if (operation.phase === "landed" && this.completedOperationId !== operation.operationId) {
      await this.finishLanded(workspacePath, {
        operationId: operation.operationId,
        resolved:
          operation.resolveAfterLanding === true ||
          (this.startedLandingOperationId === operation.operationId &&
            this.startedResolveAfterLanding),
        ...(operation.resolvedSessionIds
          ? { resolvedSessionIds: operation.resolvedSessionIds }
          : null),
      });
    } else if (
      operation.phase === "complete" &&
      this.completedOperationId !== operation.operationId
    ) {
      const { operationId } = operation;
      await this.managedWorktrees.cancelLanding({
        operationId,
        workspacePath,
        intent: "acknowledge",
      });
      if (!this.signal.aborted && this.props.workspacePath() === workspacePath) {
        this.completedOperationId = operationId;
        this.operationId = undefined;
        this.phase = "idle";
        await this.refresh(workspacePath);
      }
    }
  }

  private applyOperationPresentation(operation: typeof WorktreeLandingOperation.Encoded) {
    this.operationId = operation.operationId;
    this.stalled = operation.phase === "stalled";
    if (operation.phase === "failed") {
      this.phase = "idle";
      this.error = operation.error;
      return;
    }
    if (operation.phase === "waiting" || operation.phase === "queued") {
      if (
        operation.phase === "queued" ||
        (this.status?.landingState === "queued" &&
          this.status.landingOperationId === operation.operationId)
      )
        this.phase = "waiting";
      else if (this.phase !== "committing") this.phase = "landing";
      return;
    }
    if (operation.phase === "stalled") {
      this.phase = "paused";
      return;
    }
    if (operation.phase === "landed" || operation.phase === "complete") {
      if (operation.cleanupFailures?.length)
        this.error = operation.cleanupFailures
          .flatMap((failure) =>
            failure.cleanupFailures.map(
              (cleanup) =>
                `Sessions resolved; Cake kept ${cleanup.workingDirectory}: ${cleanup.message}`,
            ),
          )
          .join("\n");
      this.phase = "idle";
      return;
    }
    this.phase = operation.phase;
  }

  private async finishLanded(workspacePath: string, result: WorktreeLandedResult) {
    const currentStatus = this.status;
    const manualResolution =
      result.resolved &&
      this.startedLandingOperationId === result.operationId &&
      this.startedResolveAfterLanding &&
      this.startedResolutionWhileViewed;
    this.phase = "idle";
    this.stalled = false;
    this.startedLandingOperationId = undefined;
    this.startedResolveAfterLanding = false;
    if (currentStatus) {
      const record = { ...currentStatus.record, state: "landed" as const };
      Reflect.deleteProperty(record, "pendingStrategy");
      Reflect.deleteProperty(record, "pendingAutomaticLanding");
      Reflect.deleteProperty(record, "pendingLandingOperationId");
      this.status = { ...currentStatus, merged: true, record };
      if (this.presentedOperationId !== result.operationId) {
        // Presentation may have emitted a notice before an asynchronous handoff fails.
        this.presentedOperationId = result.operationId;
        await this.props.onLanded(record, { ...result, manualResolution });
      }
      if (this.signal.aborted || this.props.workspacePath() !== workspacePath) return;
    }
    this.operationId = undefined;
    await this.managedWorktrees.cancelLanding({
      operationId: result.operationId,
      workspacePath,
      intent: "acknowledge",
    });
    if (!this.signal.aborted && this.props.workspacePath() === workspacePath)
      this.completedOperationId = result.operationId;
  }

  private assertCanStart(allowAutomaticPause = false) {
    if (this.isBusy || (this.stalled && !(allowAutomaticPause && this.canReplaceAutomaticPause)))
      throw new Error("A worktree operation is already in progress.");
    if (this.props.isStreaming()) throw new Error("Wait for the current reply to finish first.");
  }

  private fail(error: unknown) {
    if (this.signal.aborted) return;
    this.error = describeError(error).message;
    this.phase = "idle";
    this.startedLandingOperationId = undefined;
    this.startedResolveAfterLanding = false;
    this.stalled = false;
  }

  private requiredWorkspacePath() {
    const workspacePath = this.props.workspacePath();
    if (!workspacePath) throw new Error("No project session is open");
    return workspacePath;
  }

  private requiredSessionId() {
    const sessionId = this.props.sessionId();
    if (!sessionId) throw new Error("Cake could not find the Project Session");
    return sessionId;
  }
}
