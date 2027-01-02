import { Effect, SubscriptionRef } from "effect";
import {
  withdrawnByResolution,
  type AutoMergeOutcome,
  type AutoMergeRequest,
} from "../../contracts/worktrees/auto-merge";
import { workTitle } from "../../contracts/session-families/session-family-document";
import { hasLanded, type WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import type { WorktreeLandingOperation } from "../../contracts/worktrees/worktree-landing-data";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import * as afterMerge from "./afterMerge";
import { recordOutsideQueue } from "./mergesOutsideQueue";
import * as landings from "./worktreeLandings";

/** How automatic merges end, one session at a time or in a batch. */

export const operationIdOf = (request: AutoMergeRequest) =>
  request.attempt ? `${request.id}:${request.attempt}` : request.id;

export const matchesOperation = (
  request: AutoMergeRequest,
  operation: WorktreeLandingOperation | undefined,
) =>
  operation?.automatic === true &&
  operation.operationId === operationIdOf(request) &&
  operation.sessionId === request.sessionId;

export const receiptIn = (record: WorktreeRecord | undefined, request: AutoMergeRequest) => {
  const receipt = record?.automaticLandingReceipt;
  return record &&
    hasLanded(record) &&
    receipt?.operationId === operationIdOf(request) &&
    receipt.sessionId === request.sessionId &&
    receipt.commit === request.commit
    ? receipt
    : undefined;
};

const readReceipt = Effect.fn("AutoMerge.readReceipt")(function* (request: AutoMergeRequest) {
  const record = (yield* (yield* ManagedWorktrees).records()).find(
    (item) => item.worktreePath === request.workspacePath,
  );
  const receipt = receiptIn(record, request);
  if (!record || !receipt) return { record };
  // The queue replays branches elsewhere, so the source branch keeps the declared commit.
  const landedCommit =
    (request.queuedAt === undefined ? record.landedSourceCommit : record.landedTargetCommit) ??
    receipt.commit;
  return { record, receipt, landedCommit };
});

export const resolvedMessage = (
  operation: Pick<WorktreeLandingOperation, "cleanupFailures"> | undefined,
) =>
  operation?.cleanupFailures?.length
    ? `Auto-merged and resolved; cleanup needs attention: ${operation.cleanupFailures.map((failure) => failure.message).join("; ")}`
    : "Auto-merged and resolved";

const uncheckedNote = (request: AutoMergeRequest, landedCommit: string) =>
  request.queuedAt === undefined ? landings.uncheckedRebaseNote(request.commit, landedCommit) : "";

export const finish = Effect.fn("AutoMerge.finish")(function* (
  request: AutoMergeRequest,
  state: AutoMergeRequest["state"],
  message: string,
  retire = false,
) {
  const storage = yield* SessionFamilyStorage;
  const coordinator = yield* WorktreeLandingCoordinator;
  let outcome: AutoMergeOutcome | undefined;
  if (state === "landed" || state === "failed") {
    const { record, receipt, landedCommit: recorded } = yield* readReceipt(request);
    const operation = (yield* SubscriptionRef.get(coordinator.state)).operations.get(
      request.workspacePath,
    );
    const landedCommit =
      recorded ?? (matchesOperation(request, operation) ? operation?.landedCommit : undefined);
    const confirmed = landedCommit !== undefined;
    if (confirmed) message += uncheckedNote(request, landedCommit);
    outcome = {
      targetBranch: record?.baseBranch ?? "unknown",
      merged: confirmed,
      resolutionSucceeded: confirmed && state === "landed" && !receipt?.staysOpen,
      message,
      ...(receipt?.staysOpen ? { label: "Merged" } : null),
      ...(confirmed ? { landedCommit } : null),
    };
    retire ||= confirmed && state !== "landed";
  }
  const applied = yield* storage.updateAutoMerge(
    request.id,
    state,
    message,
    outcome,
    request,
    retire ? false : undefined,
  );
  if (applied) {
    yield* Effect.logInfo("Merge request finished", {
      sessionId: request.sessionId,
      turnId: request.id,
      outcome: state,
      merged: outcome?.merged,
    });
    const entry = {
      id: `auto-merge:${operationIdOf(request)}:${state}`,
      kind: "automation" as const,
      title: "Auto-merge",
      trigger: "Validated task readiness",
      outcome: state === "landed" ? "Completed" : state === "canceled" ? "Skipped" : "Failed",
      detail: message,
      sessionId: request.sessionId,
    };
    if (request.projectPath !== undefined)
      Object.assign(entry, { projectPath: request.projectPath });
    yield* recordActivity(entry);
    yield* SubscriptionRef.update(coordinator.state, (current) => ({
      ...current,
      autoMergeProjects: current.autoMergeProjects?.map((item) =>
        item.projectPath === request.projectPath && item.epoch === request.epoch
          ? { ...item, status: message }
          : item,
      ),
    }));
  }
});

/** The merge as one entry of the project's activity, however often this runs. */
export const recordMerge = Effect.fn("AutoMerge.recordMerge")(function* (
  request: AutoMergeRequest,
) {
  const { record, receipt, landedCommit } = yield* readReceipt(request);
  if (!receipt) return;
  if (request.queuedAt === undefined) {
    // Cake can quit right after the merge, before the landing could say so.
    const { operations } = yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state);
    if (!matchesOperation(request, operations.get(request.workspacePath)))
      yield* afterMerge.note(request.workspacePath, landedCommit);
    yield* recordOutsideQueue({
      operationId: receipt.operationId,
      sessionId: receipt.sessionId,
      projectPath: record.projectPath,
      targetBranch: record.baseBranch,
      commit: landedCommit,
      automatic: true,
    });
  }
  yield* recordActivity({
    id: `merge:${receipt.operationId}`,
    kind: "merge",
    title: "Session auto-merged",
    projectPath: record.projectPath,
    sessionId: receipt.sessionId,
    detail: `Landed on ${record.baseBranch} · ${landedCommit.slice(0, 12)}${uncheckedNote(request, landedCommit)}`,
  });
});

/**
 * Ends a request whose merge is on record: resolves its session if that is still open. False if
 * nothing merged. Never replays Git; the receipt and the resolution must belong to this attempt.
 */
export const settleMerged = Effect.fn("AutoMerge.settleMerged")(function* (
  request: AutoMergeRequest,
) {
  const { record, receipt } = yield* readReceipt(request);
  if (!receipt) return false;
  yield* recordMerge(request);
  if (receipt.staysOpen) {
    yield* finish(request, "landed", "Merged");
    return true;
  }
  // Cake can quit after it resolved the session and before it deleted the worktree.
  const alreadyResolved =
    request.state === "canceled" &&
    request.message === withdrawnByResolution &&
    !(yield* (yield* SessionFamilyStorage).state()).pendingWithdrawals?.includes(request.sessionId);
  if (record.state === "resolved" || alreadyResolved) {
    yield* finish(request, "landed", "Auto-merged and resolved");
  } else if (
    request.state !== "canceled" &&
    receipt.resolutionAuthorized &&
    record.resolveAfterLanding
  ) {
    const recovered = yield* landings
      .inspect({
        workspacePath: request.workspacePath,
        sessionId: request.sessionId,
        automaticOperationId: receipt.operationId,
      })
      .pipe(Effect.result);
    // Resolving withdraws the declaration, so the one from before is out of date.
    const latest =
      (yield* (yield* SessionFamilyStorage).state()).autoMergeRequests?.find(
        (item) => item.id === request.id && item.attempt === request.attempt,
      ) ?? request;
    if (recovered._tag === "Failure")
      yield* finish(
        latest,
        "failed",
        `Merged; resolution recovery failed: ${recovered.failure.message}`,
      );
    else {
      const after = yield* readReceipt(request);
      const { operation } = recovered.success;
      // A checkout that could not be removed keeps its record open, although its session is
      // resolved. Only a completed resolution clears the intent.
      const resolved =
        after.receipt &&
        (after.record.state === "resolved" ||
          (!after.record.resolveAfterLanding &&
            operation?.resolvedSessionIds?.includes(request.sessionId)));
      yield* finish(
        latest,
        resolved ? "landed" : "failed",
        resolved ? resolvedMessage(operation) : "Merged; resolution could not be confirmed",
      );
    }
  } else yield* finish(request, "failed", "Merged, but session resolution was not confirmed");
  return true;
});

/** Project Chat outlives source-session resolution. Its existing binding owns notification
 * delivery; never broadcast to other projects/windows or replay. */
export const announceMerged = Effect.fn("AutoMerge.announceMerged")(function* (
  request: AutoMergeRequest,
  projectPath: string,
) {
  const connectionId = yield* (yield* RendererRequestCoordinator).connectionForSession(
    projectChatSessionId(projectPath),
  );
  if (connectionId === undefined) return;
  const document = yield* (yield* SessionFamilyStorage).state();
  (yield* ClientEvents).sendTo(connectionId, {
    type: "auto-merge-landed",
    operationId: operationIdOf(request),
    sessionId: request.sessionId,
    title: workTitle(document, request.sessionId) || `Session ${request.sessionId}`,
  });
});
