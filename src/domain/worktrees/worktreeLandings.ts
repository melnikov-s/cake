import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { Cause, Effect, FiberMap, Option, Schema, Stream, SubscriptionRef } from "effect";
import type {
  WorktreeLandRequest,
  WorktreeStatus,
} from "../../contracts/worktrees/worktree-contract";
import { hasLanded } from "../../contracts/worktrees/managed-worktree-data";
import { SessionMergeWait } from "../../contracts/worktrees/worktree-operation-data";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { renderCakePrompt } from "../application/cake-prompts";
import { mergeWaits } from "../triggers/mergeWaits";
import * as afterMerge from "./afterMerge";
import { recordOutsideQueue } from "./mergesOutsideQueue";
import { whileSwitchHeld } from "./autoMergeReadiness";
import * as worktreeLifecycle from "./worktreeLifecycle";
import { resolveCakePrompts } from "../../contracts/application/cake-prompt-defaults";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingAgent } from "../../services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { WorktreeLandingCompletion } from "../../services/worktrees/WorktreeLandingCompletion";
import {
  WorktreeLandingError,
  type WorktreeLandingOperation,
  type WorktreeLandingSnapshot,
  type WorktreePromptDecision,
} from "../../contracts/worktrees/worktree-landing-data";

import { toolPruneUnsupportedMessage } from "../../contracts/project-sessions/session-compaction";
import { measureLanding } from "../../services/diagnostics/responsiveness-diagnostics";

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const normalizeOperation = (operation: WorktreeLandingOperation): WorktreeLandingOperation => {
  const normalized = { ...operation };
  if (normalized.startedByUser === undefined) delete normalized.startedByUser;
  if (normalized.confirmAgentPrompts === undefined) delete normalized.confirmAgentPrompts;
  if (normalized.promptConfirmation === undefined) delete normalized.promptConfirmation;
  if (normalized.strategy === undefined) delete normalized.strategy;
  if (normalized.resolveAfterLanding === undefined) delete normalized.resolveAfterLanding;
  if (normalized.automatic === undefined) delete normalized.automatic;
  if (normalized.autoMergeRequestId === undefined) delete normalized.autoMergeRequestId;
  if (normalized.cancellationRequested === undefined) delete normalized.cancellationRequested;
  if (normalized.pauseReason === undefined) delete normalized.pauseReason;
  if (normalized.error === undefined) delete normalized.error;
  if (normalized.conflictFiles === undefined) delete normalized.conflictFiles;
  if (normalized.landedCommit === undefined) delete normalized.landedCommit;
  if (normalized.cleanupFailures === undefined) delete normalized.cleanupFailures;
  if (normalized.resolvedSessionIds === undefined) delete normalized.resolvedSessionIds;
  if (normalized.resolutionError === undefined) delete normalized.resolutionError;
  return normalized;
};

/** Current-first process-lifetime projection of landing and queue progress. */
export const observeOperations = Effect.fn("WorktreeLandings.observeOperations")(function* () {
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  const messages = yield* Effect.serviceOption(ScheduledMessages);
  const merges = Option.isSome(messages)
    ? messages.value.changes().pipe(
        Stream.map((snapshot) => mergeWaits(snapshot.messages)),
        Stream.changesWith(Schema.toEquivalence(Schema.Array(SessionMergeWait))),
      )
    : Stream.succeed([]);
  return Stream.zipLatest(
    SubscriptionRef.changes(coordinator.state),
    Stream.zipLatest(worktrees.observeLandingQueue(), merges),
  ).pipe(
    Stream.map(([state, [waits, sessionWaits]]) => {
      const byId = new Map([...state.operations.values()].map((item) => [item.operationId, item]));
      const update = {
        operations: [...state.operations.values()].map((operation) => {
          const wait = waits.find((item) => item.operationId === operation.operationId);
          if (!wait || operation.phase !== "queued") return operation;
          const blocker = byId.get(wait.blockingOperationId);
          const queue: NonNullable<WorktreeLandingOperation["queue"]> = {
            blockingOperationId: wait.blockingOperationId,
            position: wait.position,
            queuedAt: wait.queuedAt,
          };
          if (blocker)
            Object.assign(queue, {
              blockingSessionId: blocker.sessionId,
              blockingPhase: blocker.phase,
            });
          return { ...operation, queue };
        }),
        autoMergeProjects: state.autoMergeProjects ?? [],
        autoMergeRequests: state.autoMergeRequests ?? [],
        landingHolds: state.landingHolds ?? [],
        fastTracks: state.fastTracks ?? [],
        mergeWaits: sessionWaits,
        mergeQueues: state.mergeQueues ?? [],
        mergeQueueWork: state.mergeQueueWork ?? [],
      };
      return update;
    }),
  );
});
const asError = (operation: string) =>
  Effect.mapError(
    (cause: unknown) => new WorktreeLandingError({ operation, message: messageOf(cause) }),
  );

// Serialize admission (not the whole Git workflow) against the handoff cutover. Once
// admitted, the operation itself prevents a handoff until it finishes or is canceled.
const admitOwner =
  (sessionId: string) =>
  <A, R>(effect: Effect.Effect<A, WorktreeLandingError, R>) =>
    Effect.gen(function* () {
      const bindings = yield* Effect.serviceOption(SessionBindingStorage);
      if (Option.isNone(bindings)) return yield* effect;
      return yield* bindings.value
        .withAdmission(sessionId, "write", effect)
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof WorktreeLandingError
              ? cause
              : new WorktreeLandingError({ operation: "admission", message: cause.message }),
          ),
        );
    });

const isTerminal = (operation: WorktreeLandingOperation) =>
  operation.phase === "landed" || operation.phase === "complete" || operation.phase === "failed";

const update = Effect.fn("WorktreeLandings.update")(function* (
  workspacePath: string,
  operationId: string,
  change: (operation: WorktreeLandingOperation) => WorktreeLandingOperation,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
    Effect.gen(function* () {
      const current = state.operations.get(workspacePath);
      if (!current || current.operationId !== operationId) return [undefined, state] as const;
      const next = normalizeOperation(change(current));
      // Release before publishing a pause, so a concurrent repair cannot reclaim
      // admission only to have the old attempt release it afterwards.
      if (next.phase === "stalled" && next.kind === "landing")
        yield* worktrees.releaseLanding(workspacePath, operationId).pipe(asError("pause"));
      const operations = new Map(state.operations);
      operations.set(workspacePath, next);
      return [undefined, { ...state, operations }] as const;
    }),
  );
});

const requireStatus = Effect.fn("WorktreeLandings.requireStatus")(function* (
  workspacePath: string,
) {
  const status = yield* (yield* ManagedWorktrees).status(workspacePath).pipe(asError("status"));
  if (status) return status;
  return yield* new WorktreeLandingError({
    operation: "status",
    message: "Cake could not find that worktree",
  });
});

const configuredPrompts = (application: ApplicationState["Service"]) =>
  resolveCakePrompts(application.snapshot().cakePrompts);

const prompt = Effect.fn("WorktreeLandings.prompt")(function* (
  operation: WorktreeLandingOperation,
  text: string,
) {
  const agent = yield* WorktreeLandingAgent;
  if (operation.confirmAgentPrompts) {
    const context = yield* agent.promptContext(operation.sessionId).pipe(asError("context"));
    if ((context.estimatedTokens ?? 0) > 50_000 && !context.cacheWarm) {
      const coordinator = yield* WorktreeLandingCoordinator;
      const current = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
        operation.workspacePath,
      );
      const phase = current?.phase ?? operation.phase;
      const confirmation = {
        id: crypto.randomUUID(),
        estimatedTokens: context.estimatedTokens ?? 0,
        ...(context.canToolPrune ? null : { toolPruneUnsupported: true as const }),
      };
      // Waiting on a person must not retain the target landing reservation.
      yield* update(operation.workspacePath, operation.operationId, (item) => ({
        ...item,
        phase: "stalled",
        promptConfirmation: confirmation,
      }));
      const observed = yield* SubscriptionRef.changes(coordinator.state).pipe(
        Stream.map((state) => state.operations.get(operation.workspacePath)),
        Stream.filter(
          (item) =>
            item?.operationId !== operation.operationId ||
            item.promptConfirmation?.id !== confirmation.id ||
            item.promptConfirmation.decision !== undefined,
        ),
        Stream.runHead,
      );
      const answered = Option.getOrUndefined(observed);
      if (
        answered?.operationId !== operation.operationId ||
        answered.promptConfirmation?.id !== confirmation.id
      )
        return false;
      const decision = answered.promptConfirmation.decision;
      if (decision === "cancel") return false;
      yield* update(operation.workspacePath, operation.operationId, (item) => ({ ...item, phase }));
      if (decision === "tool-prune") {
        const result = yield* agent.toolPrune(operation.sessionId).pipe(Effect.result);
        if (result._tag === "Failure" || result.success.status !== "compacted") {
          const reason =
            result._tag === "Failure"
              ? result.failure.message
              : result.success.status === "busy"
                ? "The session is busy."
                : "There was no tool activity to remove.";
          yield* update(operation.workspacePath, operation.operationId, (item) => ({
            ...item,
            phase: "stalled",
            // An answered confirmation would keep a landing parked after its cause is fixed.
            promptConfirmation: undefined,
            error: `Tool Prune failed, so the agent request was not sent. ${reason}`,
          }));
          return false;
        }
      }
      yield* update(operation.workspacePath, operation.operationId, (item) => ({
        ...item,
        promptConfirmation: undefined,
      }));
    }
  }
  yield* agent.promptAndWait({ sessionId: operation.sessionId, text }).pipe(asError("prompt"));
  return true;
});

/** Renderer-only response, claimed once against the exact pending prompt. */
export const confirmAgentPrompt = Effect.fn("WorktreeLandings.confirmAgentPrompt")(
  function* (input: {
    readonly workspacePath: string;
    readonly operationId: string;
    readonly confirmationId: string;
    readonly decision: WorktreePromptDecision;
  }) {
    const coordinator = yield* WorktreeLandingCoordinator;
    yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
      Effect.gen(function* () {
        const current = state.operations.get(input.workspacePath);
        const confirmation = current?.promptConfirmation;
        if (
          !current?.confirmAgentPrompts ||
          current.operationId !== input.operationId ||
          current.phase !== "stalled" ||
          confirmation?.id !== input.confirmationId ||
          confirmation.decision !== undefined
        )
          return yield* new WorktreeLandingError({
            operation: "confirmAgentPrompt",
            message: "This agent request is no longer waiting for confirmation.",
          });
        if (input.decision === "tool-prune" && confirmation.toolPruneUnsupported)
          return yield* new WorktreeLandingError({
            operation: "confirmAgentPrompt",
            message: toolPruneUnsupportedMessage,
          });
        const operations = new Map(state.operations).set(input.workspacePath, {
          ...current,
          promptConfirmation: { ...confirmation, decision: input.decision },
        });
        return [undefined, { ...state, operations }] as const;
      }),
    );
  },
);

const gitBlocked = (status: WorktreeStatus) =>
  status.dirtyCount > 0 || status.merging || status.rebasing;

const landingBlocked = (status: WorktreeStatus, strategy: WorktreeLandRequest["strategy"]) =>
  gitBlocked(status) ||
  (status.aheadCount > 0 && strategy === "squash" && !status.squashMessageReady);

/** Shared UI/tool completion. Serialize intent upgrades with terminal publication so an
 * accepted merge-and-resolve cannot miss a merge that finishes during the request. */
const completeLanding = Effect.fn("WorktreeLandings.completeLanding")(function* (
  operation: WorktreeLandingOperation,
  landedCommit?: string,
  automatic?: AutomaticLanding,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  const completion = yield* WorktreeLandingCompletion;
  yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
    Effect.gen(function* () {
      const current = state.operations.get(operation.workspacePath);
      if (!current || current.operationId !== operation.operationId)
        return [undefined, state] as const;
      let completed: WorktreeLandingOperation = {
        ...current,
        phase: "landed",
        pauseReason: undefined,
        landedCommit,
        error: undefined,
        resolutionError: undefined,
      };
      if (current.resolveAfterLanding) {
        // Serialize the final automatic authorization with project epoch publication.
        // An off/new epoch cannot slip between this check and resolution admission.
        if (automatic) {
          yield* automatic.authorize;
          yield* worktrees
            .setResolveAfterLanding(operation.workspacePath, true, operation.operationId)
            .pipe(asError("resolveWorkingDirectory"));
        }
        const result = yield* measureLanding(
          operation.operationId,
          "resolution-cleanup",
          completion.resolveWorkingDirectory(operation.workspacePath),
        ).pipe(Effect.result);
        if (result._tag === "Failure") {
          completed = {
            ...completed,
            phase: "failed",
            error: result.failure.message,
            resolutionError: result.failure.message,
          };
        } else {
          const resolved = result.success;
          completed = {
            ...completed,
            resolvedSessionIds: resolved.resolvedSessionIds,
            cleanupFailures: resolved.cleanupFailures.length ? resolved.cleanupFailures : undefined,
          };
          const failure = resolved.failures.length
            ? [...resolved.failures, ...resolved.cleanupFailures]
                .map((item) => item.message)
                .join("\n")
            : undefined;
          const cleared = failure
            ? undefined
            : yield* worktrees
                .setResolveAfterLanding(operation.workspacePath, false)
                .pipe(asError("resolveWorkingDirectory"), Effect.result);
          const error =
            failure ?? (cleared?._tag === "Failure" ? cleared.failure.message : undefined);
          if (error) completed = { ...completed, phase: "failed", error, resolutionError: error };
        }
      }
      // Publish resolution evidence only with the terminal phase, never before cleanup.
      const operations = new Map(state.operations);
      operations.set(operation.workspacePath, normalizeOperation(completed));
      return [undefined, { ...state, operations }] as const;
    }),
  );
});

/** Traces a later failure on the target to a merge whose checks ran before its rebase. */
export const uncheckedRebaseNote = (declared: string, landed: string) =>
  declared === landed
    ? ""
    : ` (checks passed on ${declared.slice(0, 12)} and were not repeated after the rebase to ${landed.slice(0, 12)}: the newly merged work changed none of the same files)`;

interface AutomaticLanding {
  readonly requestId: string;
  readonly commit: string;
  readonly authorize: Effect.Effect<void, WorktreeLandingError>;
  /**
   * Checked before Git. True if the source session works again, without new input. Its readiness
   * then waits in line for a later attempt.
   */
  readonly postpone: Effect.Effect<boolean, WorktreeLandingError>;
  /** Transient presentation of confirmed Git success, never snapshot/recovery delivery. */
  readonly onLanded: Effect.Effect<void>;
  /** Retires old readiness and waits for a separate validated turn. Never lands. */
  readonly revalidate: (
    text: string,
    reason: "conflict" | "clean-rebase",
    repairFingerprint?: string,
  ) => Effect.Effect<void, WorktreeLandingError>;
}

const performLanding: (
  operation: WorktreeLandingOperation,
  automatic?: AutomaticLanding,
) => Effect.Effect<
  void,
  WorktreeLandingError,
  | ManagedWorktrees
  | WorktreeLandingAgent
  | WorktreeLandingCoordinator
  | WorktreeLandingCompletion
  | ApplicationState
  | SessionFamilyStorage
> = Effect.fn("WorktreeLandings.performLanding")(function* (operation, automatic) {
  const worktrees = yield* ManagedWorktrees;
  const application = yield* ApplicationState;
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: "landing",
    pauseReason: undefined,
    conflictFiles: undefined,
  }));
  const request: WorktreeLandRequest = automatic
    ? {
        strategy: "preserve",
        expectedSourceCommit: automatic.commit,
        automaticSessionId: operation.sessionId,
      }
    : {
        strategy: operation.strategy ?? "preserve",
        allowDirtyTarget: operation.allowDirtyTarget || undefined,
      };
  const coordinator = yield* WorktreeLandingCoordinator;
  const statusBeforeLanding = yield* requireStatus(operation.workspacePath);
  let postponed = false;
  let gitStarted = false;
  const { record } = statusBeforeLanding;
  const mayMerge = worktreeLifecycle
    .requireDirectMerge(record.projectPath)
    .pipe(
      Effect.andThen(
        operation.startedByUser ? Effect.void : worktreeLifecycle.requireReviewedMerge(record),
      ),
      Effect.provideService(ApplicationState, application),
    );
  const asGitError = Effect.mapError(
    (error: WorktreeLandingError) =>
      new ManagedWorktreeError({ operation: "merge", message: error.message }),
  );
  const families = yield* SessionFamilyStorage;
  // The engine invokes authorization after queue admission, immediately before Git, and
  // again after a rebase that keeps readiness.
  const authorize = mayMerge.pipe(
    Effect.andThen(
      Effect.gen(function* () {
        if (!automatic) return;
        // After a rebase the declared commit is no longer HEAD, so it cannot wait in line.
        if (!gitStarted) postponed = yield* automatic.postpone;
        if (postponed)
          return yield* new WorktreeLandingError({
            operation: "land",
            message: "The session started to work again; the merge waits for it.",
          });
        yield* automatic.authorize;
        gitStarted = true;
      }),
    ),
    asGitError,
  );
  const outcome = yield* worktrees
    .land(
      operation.workspacePath,
      operation.operationId,
      request,
      (phase) =>
        update(operation.workspacePath, operation.operationId, (current) => ({
          ...current,
          phase,
        })).pipe(
          Effect.provideService(WorktreeLandingCoordinator, coordinator),
          Effect.provideService(ManagedWorktrees, worktrees),
          Effect.orDie,
        ),
      authorize,
      (transition) =>
        whileSwitchHeld(
          [record.projectPath],
          mayMerge.pipe(asGitError, Effect.andThen(transition)),
        ).pipe(Effect.provideService(SessionFamilyStorage, families)),
    )
    .pipe(
      asError("land"),
      Effect.catch((error) =>
        postponed
          ? update(operation.workspacePath, operation.operationId, (current) => ({
              ...current,
              phase: "stalled",
              error: error.message,
            }))
          : Effect.fail(error),
      ),
    );
  if (!outcome) return;
  if (outcome.outcome === "landed") {
    const commit = outcome.commit ?? automatic?.commit;
    yield* recordActivity({
      id: `merge:${operation.operationId}`,
      kind: "merge",
      title: automatic ? "Session auto-merged" : "Worktree merged",
      projectPath: statusBeforeLanding.record.projectPath,
      sessionId: operation.sessionId,
      detail: `Landed on ${statusBeforeLanding.targetBranch}${commit ? ` · ${commit.slice(0, 12)}` : ""}${automatic && commit ? uncheckedRebaseNote(automatic.commit, commit) : ""}`,
    });
    if (commit) yield* afterMerge.note(operation.workspacePath, commit);
    yield* recordOutsideQueue({
      operationId: operation.operationId,
      sessionId: operation.sessionId,
      projectPath: record.projectPath,
      targetBranch: statusBeforeLanding.targetBranch,
      ...(commit ? { commit } : null),
      automatic: automatic !== undefined,
    });
    if (automatic) {
      // Retain the confirmed Git outcome even if authorization or resolution now fails.
      yield* update(operation.workspacePath, operation.operationId, (current) => ({
        ...current,
        landedCommit: outcome.commit ?? automatic.commit,
      }));
      yield* automatic.onLanded;
    }
    return yield* completeLanding(operation, outcome.commit ?? automatic?.commit, automatic);
  }
  const status = yield* requireStatus(operation.workspacePath);
  if (outcome.outcome === "revalidation-required") {
    if (!automatic)
      return yield* new WorktreeLandingError({
        operation: "land",
        message: "The rebased HEAD requires fresh validated readiness before landing.",
      });
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "validating",
      pauseReason: "clean-rebase",
      conflictFiles: undefined,
    }));
    yield* automatic.revalidate(
      `Cake cleanly rebased this worktree onto ${status.targetBranch}. HEAD is now ${outcome.commit}; the target branch has not been changed. Both sides changed some of the same files, or Cake could not compare them. Review those files and repeat only the checks for them against the final HEAD.`,
      "clean-rebase",
    );
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "stalled",
      error: "Clean-rebase validation completed; waiting for fresh authorized readiness.",
    }));
    return;
  }
  const reason = outcome.outcome === "proposal" ? "squash-message" : "conflict";
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: outcome.outcome === "proposal" ? "proposing" : "resolving",
    pauseReason: reason,
    conflictFiles: outcome.outcome === "resolving" ? outcome.files : undefined,
  }));
  if (automatic) {
    if (outcome.outcome === "proposal")
      return yield* new WorktreeLandingError({
        operation: "land",
        message: "Automatic preserve landing unexpectedly requested a squash proposal.",
      });
    yield* automatic.revalidate(
      outcome.outcome === "merge-commit-changes"
        ? outcome.message
        : renderCakePrompt(configuredPrompts(application).worktreePreserveConflict, {
            target: status.targetBranch,
            files: outcome.files,
          }),
      "conflict",
      outcome.repairFingerprint,
    );
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "stalled",
      error: "Repair completed; waiting for fresh authorized readiness.",
    }));
    return;
  }
  if (outcome.outcome === "merge-commit-changes")
    return yield* new WorktreeLandingError({ operation: "land", message: outcome.message });
  if (
    !(yield* prompt(
      operation,
      outcome.outcome === "proposal"
        ? renderCakePrompt(configuredPrompts(application).worktreeSquashMessage, {
            target: status.targetBranch,
          })
        : renderCakePrompt(
            request.strategy === "squash"
              ? configuredPrompts(application).worktreeSquashConflict
              : configuredPrompts(application).worktreePreserveConflict,
            { target: status.targetBranch, files: outcome.files },
          ),
    ))
  )
    return;
  const refreshed = yield* requireStatus(operation.workspacePath);
  if (landingBlocked(refreshed, request.strategy)) {
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "stalled",
      pauseReason: reason,
    }));
    return;
  }
  yield* performLanding(operation);
});

const reserveLanding = Effect.fn("WorktreeLandings.reserveLanding")(function* (
  operation: WorktreeLandingOperation,
) {
  const status = yield* requireStatus(operation.workspacePath);
  yield* worktreeLifecycle.requireDirectMerge(status.record.projectPath);
  yield* (yield* ManagedWorktrees)
    .prepareLanding(operation.workspacePath, operation.operationId)
    .pipe(asError("prepareLanding"));
});

const prepareCommitAndLand = Effect.fn("WorktreeLandings.prepareCommitAndLand")(function* (
  operation: WorktreeLandingOperation,
) {
  const application = yield* ApplicationState;
  yield* reserveLanding(operation);
  const status = yield* requireStatus(operation.workspacePath);
  if (status.dirtyCount === 0) return yield* performLanding(operation);
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: "committing",
    pauseReason: "commit",
  }));
  if (
    !(yield* prompt(
      operation,
      renderCakePrompt(configuredPrompts(application).worktreeCommit, {
        target: status.targetBranch,
      }),
    ))
  )
    return;
  const refreshed = yield* requireStatus(operation.workspacePath);
  // Squash proposals are requested by land, not by the preceding commit step.
  if (gitBlocked(refreshed)) {
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "stalled",
      pauseReason: "commit",
    }));
    return;
  }
  yield* performLanding(operation);
});

const prepareAndLand = Effect.fn("WorktreeLandings.prepareAndLand")(function* (
  operation: WorktreeLandingOperation,
  automatic?: AutomaticLanding,
) {
  yield* reserveLanding(operation);
  yield* performLanding(operation, automatic);
});

const adoptLanding = Effect.fn("WorktreeLandings.adoptLanding")(function* (
  operation: WorktreeLandingOperation,
  ready: boolean,
) {
  yield* reserveLanding(operation);
  if (ready) return yield* performLanding(operation);
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: "stalled",
  }));
});

const performRebase = Effect.fn("WorktreeLandings.performRebase")(function* (
  operation: WorktreeLandingOperation,
) {
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: "rebasing",
    pauseReason: undefined,
    conflictFiles: undefined,
  }));
  const application = yield* ApplicationState;
  const outcome = yield* (yield* ManagedWorktrees)
    .rebase(operation.workspacePath)
    .pipe(asError("rebase"));
  if (outcome.outcome === "rebased") {
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "complete",
    }));
    return;
  }
  const status = yield* requireStatus(operation.workspacePath);
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: "resolving-rebase",
    pauseReason: "rebase-conflict",
    conflictFiles: outcome.files,
  }));
  if (
    !(yield* prompt(
      operation,
      renderCakePrompt(configuredPrompts(application).worktreeRebaseConflict, {
        target: status.targetBranch,
        files: outcome.files,
      }),
    ))
  )
    return;
  const refreshed = yield* requireStatus(operation.workspacePath);
  if (
    refreshed.dirtyCount > 0 ||
    refreshed.merging ||
    refreshed.rebasing ||
    refreshed.behindCount > 0
  ) {
    yield* update(operation.workspacePath, operation.operationId, (current) => ({
      ...current,
      phase: "stalled",
      pauseReason: "rebase-conflict",
    }));
    return;
  }
  yield* update(operation.workspacePath, operation.operationId, (current) => ({
    ...current,
    phase: "complete",
  }));
});

const run = Effect.fn("WorktreeLandings.run")(function* (
  operation: WorktreeLandingOperation,
  worker: Effect.Effect<
    void,
    WorktreeLandingError,
    | ManagedWorktrees
    | WorktreeLandingAgent
    | WorktreeLandingCoordinator
    | WorktreeLandingCompletion
    | ApplicationState
    | SessionFamilyStorage
  >,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const supervised = worker.pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        if (operation.kind === "landing") {
          const worktrees = yield* ManagedWorktrees;
          yield* worktrees
            .releaseLanding(operation.workspacePath, operation.operationId)
            .pipe(Effect.ignore);
        }
        yield* update(operation.workspacePath, operation.operationId, (current) => ({
          ...current,
          phase: "failed",
          error: error.message,
        }));
      }),
    ),
    Effect.onInterrupt(() =>
      operation.kind === "landing"
        ? Effect.gen(function* () {
            yield* (yield* ManagedWorktrees)
              .releaseLanding(operation.workspacePath, operation.operationId)
              .pipe(Effect.orDie);
          })
        : Effect.void,
    ),
    Effect.tapCause((cause) =>
      Effect.logError("Managed Worktree landing workflow failed", Cause.pretty(cause)),
    ),
  );
  // Wait for the old attempt's interruption finalizers before reacquiring with
  // the same operation ID; FiberMap.run alone only signals replacement.
  yield* FiberMap.remove(coordinator.fibers, operation.workspacePath);
  yield* FiberMap.run(coordinator.fibers, operation.workspacePath, supervised);
});

/** Why a rebase that has not ended keeps a merge from starting, and what ends it. */
export const unfinishedRebaseMessage = (operation: WorktreeLandingOperation) =>
  operation.phase === "stalled"
    ? "A rebase is still in progress in this worktree. Its session must resolve the conflicts, stage the files and repeat `GIT_EDITOR=true git rebase --continue` until Git finishes, or give up with `git rebase --abort`. Then merge again."
    : "Cake is rebasing this worktree at the moment. Merge again when the rebase has finished.";

/**
 * Forgets a paused rebase that Git no longer has in progress. Its session continues or aborts it in
 * Git, which tells Cake nothing, so everything that such a pause would stop asks here first.
 */
export const dropFinishedRebase = Effect.fn("WorktreeLandings.dropFinishedRebase")(function* (
  workspacePath: string,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const paused = (yield* SubscriptionRef.get(coordinator.state)).operations.get(workspacePath);
  if (paused?.kind !== "rebase" || paused.phase !== "stalled") return;
  const head = yield* (yield* ManagedWorktrees).headState(workspacePath).pipe(asError("rebase"));
  if (!head || head.rebasing) return;
  yield* SubscriptionRef.updateSome(coordinator.state, (state) => {
    const current = state.operations.get(workspacePath);
    // A Retry may have claimed it meanwhile.
    if (current?.operationId !== paused.operationId || current.phase !== "stalled")
      return Option.none();
    const operations = new Map(state.operations);
    operations.delete(workspacePath);
    return Option.some({ ...state, operations });
  });
});

/** Every merge starts with this. */
export const requireNoRebase = Effect.fn("WorktreeLandings.requireNoRebase")(function* (
  workspacePath: string,
) {
  yield* dropFinishedRebase(workspacePath);
  const { state } = yield* WorktreeLandingCoordinator;
  const operation = (yield* SubscriptionRef.get(state)).operations.get(workspacePath);
  if (operation?.kind === "rebase" && !isTerminal(operation))
    return yield* new WorktreeLandingError({
      operation: "merge",
      message: unfinishedRebaseMessage(operation),
    });
});

/** A retained automatic pause is intent, not a live landing. Never replace an
 * owner repair turn or a worker that is still releasing its reservation. Called
 * under the coordinator lock shared by manual and automatic admission. */
const isParkedAutomatic = Effect.fn("WorktreeLandings.isParkedAutomatic")(function* (
  operation: WorktreeLandingOperation,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  return (
    operation.automatic === true &&
    operation.phase === "stalled" &&
    !(yield* FiberMap.has(coordinator.fibers, operation.workspacePath))
  );
});

const insert = Effect.fn("WorktreeLandings.insert")(function* (
  operation: WorktreeLandingOperation,
  recovery?: WorktreeStatus["record"],
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  const inserted = yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
    Effect.gen(function* () {
      const current = state.operations.get(operation.workspacePath);
      if (current?.cancellationRequested) return [false, state] as const;
      if (
        current &&
        !isTerminal(current) &&
        !(current.phase === "stalled" && current.automatic && operation.automatic) &&
        !(
          operation.kind === "landing" &&
          !operation.automatic &&
          (yield* isParkedAutomatic(current))
        )
      )
        return [false, state] as const;
      if (recovery) {
        const latest = (yield* worktrees.records().pipe(asError("inspect"))).find(
          (record) => record.worktreePath === operation.workspacePath,
        );
        // A Git snapshot can predate cancellation/retirement. Check durable intent
        // under the cancellation lock before giving that snapshot a new worker.
        if (
          !latest ||
          !["active", "landed"].includes(latest.state ?? "active") ||
          latest.pendingStrategy !== recovery.pendingStrategy ||
          latest.pendingLandingOperationId !== recovery.pendingLandingOperationId ||
          latest.pendingAutomaticLanding !== recovery.pendingAutomaticLanding
        )
          return [false, state] as const;
      }
      const operations = new Map(state.operations);
      operations.set(operation.workspacePath, normalizeOperation(operation));
      return [true, { ...state, operations }] as const;
    }),
  ).pipe(admitOwner(operation.sessionId));
  if (!inserted && !recovery)
    return yield* new WorktreeLandingError({
      operation: "start",
      message: "A worktree operation is already in progress.",
    });
  return inserted;
});

export const start = Effect.fn("WorktreeLandings.start")(function* (input: {
  readonly operationId: string;
  readonly workspacePath: string;
  readonly sessionId: string;
  readonly strategy: WorktreeLandRequest["strategy"];
  readonly allowDirtyTarget: boolean;
  readonly commitBeforeLanding: boolean;
  readonly resolveAfterLanding?: boolean;
  readonly automatic?: AutomaticLanding;
  readonly confirmAgentPrompts?: boolean;
  readonly startedByUser?: true;
}) {
  const status = yield* requireStatus(input.workspacePath);
  yield* worktreeLifecycle.requireDirectMerge(status.record.projectPath);
  if (input.automatic && input.commitBeforeLanding)
    return yield* new WorktreeLandingError({
      operation: "start",
      message: "Auto-merge requires fresh validated readiness; ordinary retry is unavailable.",
    });
  yield* requireNoRebase(input.workspacePath);
  const operation = normalizeOperation({
    operationId: input.operationId,
    workspacePath: input.workspacePath,
    sessionId: input.sessionId,
    kind: "landing",
    phase: "waiting",
    strategy: input.strategy,
    allowDirtyTarget: input.allowDirtyTarget,
    resolveAfterLanding: input.resolveAfterLanding || undefined,
    automatic: input.automatic ? true : undefined,
    autoMergeRequestId: input.automatic?.requestId,
    startedByUser: input.startedByUser,
    confirmAgentPrompts: input.confirmAgentPrompts && !input.automatic ? true : undefined,
  });
  yield* insert(operation);
  yield* run(
    operation,
    Effect.gen(function* () {
      if (input.resolveAfterLanding && !input.automatic)
        yield* (yield* ManagedWorktrees)
          .setResolveAfterLanding(input.workspacePath, true)
          .pipe(asError("start"));
      yield* input.commitBeforeLanding
        ? prepareCommitAndLand(operation)
        : prepareAndLand(operation, input.automatic);
    }),
  );
  return operation;
});

/** Start/join the same landing workflow as UI Merge & resolve. The coordinator's
 * existing state lock owns duplicate admission and resolve-intent upgrades. */
export const mergeAndResolve = Effect.fn("WorktreeLandings.mergeAndResolve")(function* (input: {
  readonly workspacePath: string;
  readonly sessionId: string;
}) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  yield* requireNoRebase(input.workspacePath);
  const claimed = yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
    Effect.gen(function* () {
      const current = state.operations.get(input.workspacePath);
      if (current?.cancellationRequested)
        return yield* new WorktreeLandingError({
          operation: "mergeAndResolve",
          message: "Finish cancellation before starting another landing.",
        });
      if (current?.automatic && !isTerminal(current) && !(yield* isParkedAutomatic(current)))
        return yield* new WorktreeLandingError({
          operation: "mergeAndResolve",
          message: "An automatic worktree operation is already in progress.",
        });
      if (current && !isTerminal(current) && current.kind !== "landing")
        return yield* new WorktreeLandingError({
          operation: "mergeAndResolve",
          message: unfinishedRebaseMessage(current),
        });
      const record = (yield* worktrees.records().pipe(asError("mergeAndResolve"))).find(
        (item) => item.worktreePath === input.workspacePath,
      );
      const status = yield* worktrees.status(input.workspacePath).pipe(asError("mergeAndResolve"));
      const alreadyLanded =
        record !== undefined &&
        hasLanded(record) &&
        (!status || (!gitBlocked(status) && status.aheadCount === 0));
      if (record) yield* worktreeLifecycle.requireDirectMerge(record.projectPath);
      if (
        alreadyLanded &&
        current?.phase === "landed" &&
        current.resolveAfterLanding &&
        current.resolvedSessionIds !== undefined
      )
        return [{ operation: current, start: false, alreadyLanded }, state] as const;
      if (!record)
        return yield* new WorktreeLandingError({
          operation: "mergeAndResolve",
          message: "Cake could not find that worktree",
        });
      yield* worktrees
        .setResolveAfterLanding(input.workspacePath, true)
        .pipe(asError("mergeAndResolve"));
      // Explicit manual intent replaces a parked automatic pause; it must not
      // inherit automatic authorization, readiness or the old operation ID.
      const joining = current && !current.automatic && !isTerminal(current);
      const operation = normalizeOperation(
        joining
          ? { ...current, resolveAfterLanding: true }
          : {
              operationId: crypto.randomUUID(),
              workspacePath: input.workspacePath,
              sessionId: input.sessionId,
              kind: "landing",
              phase: "waiting",
              strategy: "preserve",
              allowDirtyTarget: false,
              resolveAfterLanding: true,
            },
      );
      const operations = new Map(state.operations);
      operations.set(input.workspacePath, operation);
      return [
        { operation, start: !joining, alreadyLanded },
        { ...state, operations },
      ] as const;
    }),
  ).pipe(admitOwner(input.sessionId));
  if (claimed.start)
    yield* run(
      claimed.operation,
      claimed.alreadyLanded
        ? completeLanding(claimed.operation)
        : prepareCommitAndLand(claimed.operation),
    );
  return claimed.operation;
});

export const startRebase = Effect.fn("WorktreeLandings.startRebase")(function* (input: {
  readonly confirmAgentPrompts?: boolean;
  readonly operationId: string;
  readonly workspacePath: string;
  readonly sessionId: string;
}) {
  yield* requireStatus(input.workspacePath);
  const operation = normalizeOperation({
    operationId: input.operationId,
    workspacePath: input.workspacePath,
    sessionId: input.sessionId,
    kind: "rebase",
    confirmAgentPrompts: input.confirmAgentPrompts ? true : undefined,
    phase: "rebasing",
    allowDirtyTarget: false,
  });
  yield* insert(operation);
  yield* run(operation, performRebase(operation));
  return operation;
});

/**
 * The user's Rebase for an agent that calls it in its own turn. It gets the conflicts as the
 * result instead of another turn, so Git alone keeps an unfinished rebase.
 */
export const rebaseInTurn = Effect.fn("WorktreeLandings.rebaseInTurn")(function* (input: {
  readonly workspacePath: string;
  readonly sessionId: string;
}) {
  const { workspacePath, sessionId } = input;
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  yield* requireStatus(workspacePath);
  const paused = (yield* SubscriptionRef.get(coordinator.state)).operations.get(workspacePath);
  if (paused?.kind === "rebase" && paused.phase === "stalled")
    yield* cancel(workspacePath, paused.operationId);
  const operationId = crypto.randomUUID();
  return yield* Effect.acquireUseRelease(
    insert({
      operationId,
      workspacePath,
      sessionId,
      kind: "rebase",
      phase: "rebasing",
      allowDirtyTarget: false,
    }),
    () => worktrees.rebase(workspacePath).pipe(asError("rebase")),
    () =>
      SubscriptionRef.update(coordinator.state, (state) => {
        if (state.operations.get(workspacePath)?.operationId !== operationId) return state;
        const operations = new Map(state.operations);
        operations.delete(workspacePath);
        return { ...state, operations };
      }),
  );
});

export const retry = Effect.fn("WorktreeLandings.retry")(function* (input: {
  readonly startedByUser?: true;
  readonly confirmAgentPrompts?: boolean;
  readonly workspacePath: string;
  readonly sessionId: string;
}) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const application = yield* ApplicationState;
  const status = yield* requireStatus(input.workspacePath);
  const current = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
    input.workspacePath,
  );
  if (current?.kind === "landing")
    yield* worktreeLifecycle.requireDirectMerge(status.record.projectPath);
  if (current?.automatic)
    return yield* new WorktreeLandingError({
      operation: "retry",
      message:
        "Automatic landing requires fresh commit-bound readiness and current Auto-merge authorization.",
    });
  const operation = yield* SubscriptionRef.modify(coordinator.state, (state) => {
    const current = state.operations.get(input.workspacePath);
    if (
      !current ||
      current.phase !== "stalled" ||
      current.automatic ||
      current.cancellationRequested
    )
      return [undefined, state] as const;
    const retryPhase =
      current.pauseReason === "rebase-conflict"
        ? "rebasing"
        : current.pauseReason === "commit"
          ? "committing"
          : current.pauseReason === "squash-message"
            ? "proposing"
            : "resolving";
    const claimed = normalizeOperation({
      ...current,
      sessionId: input.sessionId,
      startedByUser: input.startedByUser,
      confirmAgentPrompts: input.confirmAgentPrompts ? true : undefined,
      promptConfirmation: undefined,
      phase: retryPhase,
      error: undefined,
    });
    const operations = new Map(state.operations);
    operations.set(input.workspacePath, claimed);
    return [claimed, { ...state, operations }] as const;
  }).pipe(admitOwner(input.sessionId));
  if (!operation)
    return yield* new WorktreeLandingError({
      operation: "retry",
      message: current?.automatic
        ? "Auto-merge requires fresh validated readiness; ordinary retry is unavailable."
        : "No paused worktree operation is waiting to retry.",
    });
  const worker =
    operation.pauseReason === "rebase-conflict"
      ? performRebase(operation)
      : operation.pauseReason === "commit"
        ? Effect.gen(function* () {
            yield* update(operation.workspacePath, operation.operationId, (item) => ({
              ...item,
              phase: "committing",
            }));
            if (
              !(yield* prompt(
                operation,
                renderCakePrompt(configuredPrompts(application).worktreeCommit, {
                  target: status.targetBranch,
                }),
              ))
            )
              return;
            const refreshed = yield* requireStatus(operation.workspacePath);
            if (gitBlocked(refreshed)) {
              yield* update(operation.workspacePath, operation.operationId, (item) => ({
                ...item,
                phase: "stalled",
              }));
              return;
            }
            yield* performLanding(operation);
          })
        : Effect.gen(function* () {
            // Retry Git first so resolved conflicts resume landing and any remaining
            // conflicts are prompted with the engine's current file list.
            if (
              operation.pauseReason !== "squash-message" ||
              !landingBlocked(status, operation.strategy ?? "preserve")
            )
              return yield* performLanding(operation);
            yield* update(operation.workspacePath, operation.operationId, (item) => ({
              ...item,
              phase: "proposing",
            }));
            if (
              !(yield* prompt(
                operation,
                renderCakePrompt(configuredPrompts(application).worktreeSquashMessage, {
                  target: status.targetBranch,
                }),
              ))
            )
              return;
            const refreshed = yield* requireStatus(operation.workspacePath);
            if (landingBlocked(refreshed, operation.strategy ?? "preserve")) {
              yield* update(operation.workspacePath, operation.operationId, (item) => ({
                ...item,
                phase: "stalled",
              }));
              return;
            }
            yield* performLanding(operation);
          });
  yield* run(operation, worker);
  return operation;
});

/** Called only after claiming the matching operation under the coordinator lock.
 * Storage's atomic update makes revocation sticky against toggle reauthorization,
 * including an epoch/attempt change published before retirement finishes. */
const revokeRetiredReadiness = Effect.fn("WorktreeLandings.revokeRetiredReadiness")(function* (
  operation: WorktreeLandingOperation,
  canceled = operation.phase !== "failed",
) {
  if (!operation.automatic || !operation.autoMergeRequestId) return;
  yield* revokeReadiness(
    operation.workspacePath,
    operation.autoMergeRequestId,
    canceled ? "Automatic landing canceled; fresh task readiness required." : operation.error,
  );
});

/** Revoke only this declaration and its explicitly linked repairs, never a newer task. */
export const revokeReadiness = Effect.fn("WorktreeLandings.revokeReadiness")(function* (
  workspacePath: string,
  requestId: string,
  message?: string,
) {
  const storage = yield* SessionFamilyStorage;
  const requests =
    (yield* storage.state().pipe(asError("retireReadiness"))).autoMergeRequests ?? [];
  const ids = new Set([requestId]);
  for (const id of ids) {
    const previous = requests.find((request) => request.id === id);
    if (!previous || previous.workspacePath !== workspacePath) continue;
    for (const request of requests)
      if (
        request.repairOfRequestId === id &&
        request.workspacePath === workspacePath &&
        request.sessionId === previous.sessionId &&
        request.projectPath === previous.projectPath &&
        request.runId === previous.runId &&
        request.repairAttempt === (previous.repairAttempt ?? 0) + 1
      )
        ids.add(request.id);
  }
  for (const id of ids)
    yield* storage.invalidateAutoMerge(workspacePath, id, message).pipe(asError("retireReadiness"));
});

/** Reconcile cancellation before considering any readiness, including failed/canceled
 * requests that the ordinary scheduler skips. Keep the marker if persistence fails. */
export const reconcileCancellations = Effect.fn("WorktreeLandings.reconcileCancellations")(
  function* () {
    const coordinator = yield* WorktreeLandingCoordinator;
    yield* SubscriptionRef.updateSomeEffect(coordinator.state, (state) =>
      Effect.gen(function* () {
        const canceled = [...state.operations].filter(
          ([, operation]) =>
            operation.cancellationRequested && operation.automatic && operation.autoMergeRequestId,
        );
        // This runs on every auto-merge tick; no cancellation means no publication.
        if (!canceled.length) return Option.none();
        const operations = new Map(state.operations);
        for (const [path, operation] of canceled) {
          yield* revokeRetiredReadiness(operation);
          operations.set(
            path,
            normalizeOperation({
              ...operation,
              phase: "failed",
              cancellationRequested: undefined,
              error: "Automatic landing canceled; fresh task readiness required.",
            }),
          );
        }
        return Option.some({ ...state, operations });
      }),
    ).pipe(Effect.uninterruptible);
  },
);

export const acknowledge = Effect.fn("WorktreeLandings.acknowledge")(function* (
  workspacePath: string,
  operationId: string,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const error = yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
    Effect.gen(function* () {
      const current = state.operations.get(workspacePath);
      if (!current || current.operationId !== operationId || !isTerminal(current))
        return [undefined, state] as const;
      // Successful acknowledgment must retain the scheduler's confirmed outcome.
      const revoked = yield* (
        current.phase === "failed" ? revokeRetiredReadiness(current) : Effect.void
      ).pipe(Effect.result);
      const operations = new Map(state.operations);
      if (revoked._tag === "Failure")
        operations.set(workspacePath, { ...current, cancellationRequested: true });
      else operations.delete(workspacePath);
      return [
        revoked._tag === "Failure" ? revoked.failure : undefined,
        { ...state, operations },
      ] as const;
    }),
  ).pipe(Effect.uninterruptible);
  if (error) return yield* error;
});

export const cancel = Effect.fn("WorktreeLandings.cancel")(function* (
  workspacePath: string,
  operationId: string,
) {
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  const error = yield* SubscriptionRef.modifyEffect(coordinator.state, (state) =>
    Effect.gen(function* () {
      const current = state.operations.get(workspacePath);
      // Claim against Retry/reconciliation before interrupting a worker. A delayed
      // renderer request must never cancel a newer or already-started attempt.
      if (!current || current.operationId !== operationId) return [undefined, state] as const;
      if (current.phase !== "waiting" && current.phase !== "queued" && current.phase !== "stalled")
        return yield* new WorktreeLandingError({
          operation: "cancel",
          message: "This merge has already started and can no longer be canceled.",
        });
      if (current.kind === "landing" && (current.phase === "waiting" || current.phase === "queued"))
        // The engine atomically proves that FIFO promotion has not won.
        yield* worktrees
          .cancelLanding(workspacePath, current.operationId, true)
          .pipe(asError("cancel"));
      const retired = yield* Effect.gen(function* () {
        yield* revokeRetiredReadiness(current, true);
        yield* FiberMap.remove(coordinator.fibers, workspacePath);
        // Retire durable intent only after preparation/worker finalizers have settled.
        if (current.kind === "landing")
          yield* worktrees
            .cancelLanding(workspacePath, current.operationId)
            .pipe(asError("cancel"));
        if (current.resolveAfterLanding)
          yield* worktrees.setResolveAfterLanding(workspacePath, false).pipe(asError("cancel"));
      }).pipe(Effect.result);
      const operations = new Map(state.operations);
      if (retired._tag === "Failure")
        // FIFO cancellation may already have failed its waiter. Preserve this intent
        // when that worker subsequently publishes failed; never turn it into a retry.
        operations.set(workspacePath, { ...current, cancellationRequested: true });
      else operations.delete(workspacePath);
      return [
        retired._tag === "Failure" ? retired.failure : undefined,
        { ...state, operations },
      ] as const;
    }),
  ).pipe(Effect.uninterruptible);
  if (error) return yield* error;
});

export const inspect = Effect.fn("WorktreeLandings.inspect")(function* (input: {
  readonly workspacePath: string;
  readonly sessionId: string;
  readonly automaticOperationId?: string;
}) {
  const worktrees = yield* ManagedWorktrees;
  const coordinator = yield* WorktreeLandingCoordinator;
  const durableRecord = (yield* worktrees.records().pipe(asError("inspect"))).find(
    (record) => record.worktreePath === input.workspacePath,
  );
  const existing = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
    input.workspacePath,
  );
  let status = yield* worktrees.status(input.workspacePath).pipe(asError("inspect"));
  if (
    durableRecord &&
    durableRecord.state !== "resolved" &&
    hasLanded(durableRecord) &&
    durableRecord.resolveAfterLanding &&
    (!input.automaticOperationId ||
      (durableRecord.automaticLandingReceipt?.operationId === input.automaticOperationId &&
        durableRecord.automaticLandingReceipt.sessionId === input.sessionId &&
        durableRecord.automaticLandingReceipt.resolutionAuthorized)) &&
    (!existing || isTerminal(existing)) &&
    (!status || (!gitBlocked(status) && status.aheadCount === 0))
  ) {
    const result = yield* (yield* WorktreeLandingCompletion).resolveWorkingDirectory(
      input.workspacePath,
    );
    if (result.failures.length > 0)
      return yield* new WorktreeLandingError({
        operation: "resolveWorkingDirectory",
        message: [...result.failures, ...result.cleanupFailures]
          .map((failure) => failure.message)
          .join("\n"),
      });
    yield* worktrees
      .setResolveAfterLanding(input.workspacePath, false)
      .pipe(asError("resolveWorkingDirectory"));
    // Recovery of a landed resolve intent completes resolution only, never Git landing.
    const current = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
      input.workspacePath,
    );
    const completed = normalizeOperation({
      operationId: current?.operationId ?? crypto.randomUUID(),
      workspacePath: input.workspacePath,
      sessionId: current?.sessionId ?? input.sessionId,
      kind: "landing",
      phase: "landed",
      allowDirtyTarget: current?.allowDirtyTarget ?? false,
      resolveAfterLanding: true,
      resolvedSessionIds: result.resolvedSessionIds,
      cleanupFailures: result.cleanupFailures.length > 0 ? result.cleanupFailures : undefined,
    });
    if (current) yield* update(input.workspacePath, current.operationId, () => completed);
    else if (result.cleanupFailures.length > 0) yield* insert(completed);
    status = yield* worktrees.status(input.workspacePath).pipe(asError("inspect"));
  }
  let operation = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
    input.workspacePath,
  );
  if (
    !operation &&
    status &&
    (status.record.pendingStrategy || status.rebasing) &&
    (!status.record.pendingStrategy ||
      !(yield* worktreeLifecycle.forProject(status.record.projectPath)).landsThroughPullRequests)
  ) {
    const strategy = status.record.pendingStrategy;
    const proposing = strategy === "squash" && !status.merging && !status.rebasing;
    const automatic = status.record.pendingAutomaticLanding || undefined;
    const ready = !automatic && strategy !== undefined && !landingBlocked(status, strategy);
    operation = normalizeOperation({
      operationId: status.landingOperationId ?? crypto.randomUUID(),
      workspacePath: input.workspacePath,
      sessionId: input.sessionId,
      kind: strategy ? "landing" : "rebase",
      phase: status.record.pendingAutomaticLanding
        ? "stalled"
        : strategy
          ? "waiting"
          : ready
            ? "rebasing"
            : "stalled",
      strategy,
      allowDirtyTarget: false,
      resolveAfterLanding: automatic || status.record.resolveAfterLanding,
      automatic,
      pauseReason: ready
        ? undefined
        : automatic && !gitBlocked(status)
          ? "clean-rebase"
          : strategy
            ? proposing
              ? "squash-message"
              : "conflict"
            : "rebase-conflict",
    });
    if (yield* insert(operation, status.record)) {
      if (strategy && !operation.automatic) yield* run(operation, adoptLanding(operation, ready));
    } else
      operation = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
        input.workspacePath,
      );
  }
  if (operation?.phase === "stalled") {
    if (!status || durableRecord?.state === "resolved" || durableRecord?.state === "missing") {
      yield* update(input.workspacePath, operation.operationId, (current) => ({
        ...current,
        phase: "failed",
        error: "The worktree is unavailable or already resolved; no landing was replayed.",
      }));
      if (operation.kind === "landing")
        yield* worktrees
          .releaseLanding(input.workspacePath, operation.operationId)
          .pipe(asError("inspect"));
    } else if (
      !operation.automatic &&
      !operation.cancellationRequested &&
      !operation.promptConfirmation &&
      !landingBlocked(status, operation.strategy ?? "preserve") &&
      (operation.kind === "landing" || status.behindCount === 0)
    ) {
      // Claim once under the same lock as Retry/cancel. Inspection is reconciliation,
      // not new merge authority: only the existing manual intent can continue.
      const pausedId = operation.operationId;
      const claimed = yield* SubscriptionRef.modify(coordinator.state, (state) => {
        const current = state.operations.get(input.workspacePath);
        if (
          current?.operationId !== pausedId ||
          current.phase !== "stalled" ||
          current.automatic ||
          current.cancellationRequested ||
          current.promptConfirmation
        )
          return [undefined, state] as const;
        const resumed = normalizeOperation({ ...current, phase: "waiting", error: undefined });
        const operations = new Map(state.operations).set(input.workspacePath, resumed);
        return [resumed, { ...state, operations }] as const;
      });
      if (claimed)
        yield* run(
          claimed,
          claimed.kind === "rebase"
            ? update(input.workspacePath, claimed.operationId, (current) => ({
                ...current,
                phase: "complete",
              }))
            : prepareAndLand(claimed),
        );
    } else if (!status.rebasing) yield* dropFinishedRebase(input.workspacePath);
    operation = (yield* SubscriptionRef.get(coordinator.state)).operations.get(input.workspacePath);
  }
  const snapshot: WorktreeLandingSnapshot = {};
  if (status) Object.assign(snapshot, { status });
  if (operation) Object.assign(snapshot, { operation });
  return snapshot;
});
