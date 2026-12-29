import { Clock, Effect, Option, SubscriptionRef } from "effect";
import type { ApplicationState as ApplicationStateValue } from "../../contracts/application/application-data";
import {
  landingHoldReason,
  type SessionFamilyDocument,
  type SessionRelationship,
} from "../../contracts/session-families/session-family-document";
import {
  completionPrefix,
  isRoutineMergeReview,
  mergeReview,
} from "../../contracts/worktrees/completion-review";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  WorktreeLandingCoordinator,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import {
  automaticReviews,
  planDelegatedReviews,
  reviewDelegatedResult,
  withdrawReview,
} from "../projects/projectTodos";
import { sessionsToWake } from "../triggers/mergeWaits";
import { projectAutoMergeBlock } from "./autoMergeHandoff";
import { hasMergeQueue } from "./mergeQueuePolicy";
import { landingPending } from "./sessionLandings";

// Give the source session and landing admission room to settle before flagging a delay.
const LANDING_GRACE_MS = 60_000;

const landingState = Effect.fn("DelegatedCompletionReviews.landingState")(function* () {
  return yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state);
});

const hasSettled = (request: AutoMergeRequest) =>
  request.settledAt !== undefined ||
  request.state === "ready" ||
  request.state === "landing" ||
  request.state === "landed" ||
  (request.state === "failed" && (request.readyToMerge || request.outcome));

interface ReviewDecision {
  readonly id: string;
  readonly workspacePath: string;
  readonly settledAt: string | null;
  readonly reason: string;
  readonly checkForChanges: boolean;
  readonly availableAt?: number;
}

function decision(
  owner: SessionRelationship,
  document: SessionFamilyDocument,
  requests: readonly AutoMergeRequest[],
  application: ApplicationStateValue,
  landing: WorktreeLandingCoordinatorState,
  toWake: ReadonlySet<string>,
): ReviewDecision | undefined {
  const { sessionId, projectPath, taskCompletion } = owner;
  if (owner.purpose !== "delegated") return;
  const project = application.projects.find((item) => item.path === projectPath);
  if (!project) return;
  if (taskCompletion) {
    // It never had a worktree, so there is nothing to land. Its owner gets the result as usual.
    if (taskCompletion.workspacePath === projectPath) return;
    if (landingPending(sessionId, { document, landing })) return;
    // It goes on with the task once another session's work merges.
    if (toWake.has(sessionId)) return;
    const declaration = requests.find((item) => item.id === taskCompletion.turnId);
    const block =
      projectAutoMergeBlock(project) ??
      (!isDirectProjectChatDelegation(
        document,
        { sessionId, projectPath, workspacePath: taskCompletion.workspacePath },
        projectChatSessionId(projectPath),
      )
        ? "this task was not directly delegated by the owning Project Chat"
        : undefined);
    const reason =
      declaration?.message ??
      (block ? `Auto-merge unavailable: ${block}.` : mergeReview.missingReadiness);
    return {
      id: `delegated-completion:${taskCompletion.turnId}`,
      workspacePath: taskCompletion.workspacePath,
      settledAt: taskCompletion.settledAt,
      reason: completionPrefix + reason,
      checkForChanges: !declaration?.outcome && declaration?.state !== "failed",
    };
  }
  const latest = requests.at(-1);
  if (!latest || latest.projectPath !== projectPath) return;
  // Repair is part of the same decision. If its turn stopped before declaring fresh readiness,
  // the settled predecessor can still have a terminal failure that needs review.
  let request = latest;
  let root = latest;
  while (root.repairOfRequestId !== undefined) {
    const previous = requests.find((item) => item.id === root.repairOfRequestId);
    if (
      !previous ||
      previous.projectPath !== root.projectPath ||
      previous.workspacePath !== root.workspacePath ||
      previous.runId !== root.runId ||
      (previous.repairAttempt ?? 0) + 1 !== root.repairAttempt
    )
      break;
    root = previous;
    if (!hasSettled(request)) request = previous;
  }
  if (
    !hasSettled(request) ||
    request.reviewSuperseded ||
    request.state === "landed" ||
    request.state === "landing" ||
    request.state === "pending"
  )
    return;
  // Project Chat has the next step. What failed or already merged is not what it waits with.
  if (
    landingHoldReason(document, sessionId) !== undefined &&
    request.state !== "failed" &&
    !request.outcome?.merged
  )
    return;
  // Neither the app run nor the epoch limits what waits in the merge queue.
  if (request.queuedAt !== undefined && request.state === "ready" && request.readyToMerge) return;
  const settledAt = request.settledAt ?? null;
  // Do not backfill historical outcomes someone already acted on. This is a legacy-only
  // safeguard, not a dependency on reading or handling normal task reports.
  if (
    !settledAt &&
    document.completionInbox?.some(
      (item) =>
        (item.id === request.id || item.id === root.id || item.id === sessionId) &&
        item.sessionId === sessionId &&
        item.closed,
    )
  )
    return;
  const preference = landing.autoMergeProjects?.find((item) => item.projectPath === projectPath);
  const operation = landing.operations.get(request.workspacePath);
  const waitingForRepair =
    request.state === "canceled" && request.message === "Repair requires fresh readiness";
  // Successful repair retires the old commit before the new turn necessarily settles.
  if (
    waitingForRepair &&
    operation?.automatic &&
    operation.autoMergeRequestId === request.id &&
    !operation.cancellationRequested &&
    ["resolving", "validating", "stalled"].includes(operation.phase)
  )
    return;
  let reason: string | undefined;
  let availableAt: number | undefined;
  const afterGrace = settledAt === null ? undefined : Date.parse(settledAt) + LANDING_GRACE_MS;
  if (request.outcome?.merged && !request.outcome.resolutionSucceeded)
    reason = `Review session resolution; the work was already merged. ${request.outcome.message}`;
  else if (waitingForRepair)
    reason =
      "Auto-merge repair was interrupted before fresh validated readiness. Inspect the worktree before retrying.";
  else if (request.state === "failed" || request.state === "canceled")
    reason = `Review the worktree before proceeding. ${request.outcome?.message ?? request.message ?? "Automatic landing did not finish."}`;
  else if (project.settings?.worktreeLanding === "pull-request") reason = mergeReview.pullRequest;
  else if (request.runId !== landing.autoMergeRunId) reason = mergeReview.expired;
  else if (!isDirectProjectChatDelegation(document, request, projectChatSessionId(projectPath)))
    reason = mergeReview.indirect;
  else if (hasMergeQueue(project)) {
    // It is about to join the queue.
    reason = mergeReview.waiting;
    availableAt = afterGrace;
  } else if (!preference?.enabled) reason = mergeReview.disabled;
  else if (request.epoch !== preference.epoch) reason = mergeReview.changed;
  else if (
    settledAt !== null &&
    (request.message === "Waiting for session to become idle" ||
      (operation && !["failed", "landed", "complete"].includes(operation.phase)))
  ) {
    availableAt = afterGrace;
    if (!Number.isFinite(availableAt)) return;
    reason = mergeReview.waiting;
  }
  return reason
    ? {
        id: `delegated-completion:${root.id}`,
        workspacePath: request.workspacePath,
        settledAt,
        reason,
        checkForChanges: request.state === "ready" && !request.outcome && availableAt === undefined,
        ...(availableAt === undefined ? null : { availableAt }),
      }
    : undefined;
}

/** The user read this result in the chat. A failure still needs them. */
const wasShown = Effect.fn("DelegatedCompletionReviews.wasShown")(function* (
  sessionId: string,
  { reason, settledAt }: ReviewDecision,
) {
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  if (Option.isNone(memory) || settledAt === null || !isRoutineMergeReview(reason)) return false;
  return yield* memory.value.wasShown(sessionLink(sessionId), Date.parse(settledAt));
});

interface ReviewInputs {
  readonly document: SessionFamilyDocument;
  readonly application: ApplicationStateValue;
  readonly landing: WorktreeLandingCoordinatorState;
  readonly toWake: ReadonlySet<string>;
}

function sameInputs(a: ReviewInputs, b: ReviewInputs) {
  return (
    a.document === b.document &&
    a.application.projects === b.application.projects &&
    a.application.cakeChatTodos === b.application.cakeChatTodos &&
    a.landing.operations === b.landing.operations &&
    a.landing.autoMergeProjects === b.landing.autoMergeProjects &&
    a.landing.stoppedWork === b.landing.stoppedWork &&
    a.landing.autoMergeRunId === b.landing.autoMergeRunId &&
    a.toWake.size === b.toWake.size &&
    [...a.toWake].every((sessionId) => b.toWake.has(sessionId))
  );
}

function planReviews({ document, application, landing, toWake }: ReviewInputs) {
  if (!document.sessionPurposes?.length) return [];
  const bySession = new Map<string, AutoMergeRequest[]>();
  for (const request of document.autoMergeRequests ?? []) {
    const requests = bySession.get(request.sessionId);
    if (requests) requests.push(request);
    else bySession.set(request.sessionId, [request]);
  }
  let plan: ReturnType<typeof planDelegatedReviews> | undefined;
  return document.sessionPurposes.flatMap((owner) => {
    const review = decision(
      owner,
      document,
      bySession.get(owner.sessionId) ?? [],
      application,
      landing,
      toWake,
    );
    if (!review) return [];
    plan ??= planDelegatedReviews(application);
    const todo = plan({ ...review, sessionId: owner.sessionId });
    return todo ? [{ review, todo, projectPath: owner.projectPath }] : [];
  });
}

/** Requests about work whose readiness was accepted since, so that Cake lands it. */
function planWithdrawals({ document, application, landing, toWake }: ReviewInputs, now: number) {
  return automaticReviews(application).filter(({ sessionId }) => {
    const requests = (document.autoMergeRequests ?? []).filter(
      (item) => item.sessionId === sessionId,
    );
    // Any other landing, such as a rebase, leaves the request as true as it was.
    if (!requests.at(-1)?.readyToMerge || !landingPending(sessionId, { document, landing }))
      return false;
    const owner = document.sessionPurposes?.find((item) => item.sessionId === sessionId);
    const review = owner && decision(owner, document, requests, application, landing, toWake);
    return !review || (review.availableAt !== undefined && now < review.availableAt);
  });
}

/** The serial recovery worker owns one in-memory plan. Snapshots invalidate it; the clock
 * only wakes pending work. No result is persisted here except through to-do authority. */
export function makeReconciler() {
  let previous: ReviewInputs | undefined;
  let pending: ReturnType<typeof planReviews> = [];
  let nextPassAt = Infinity;

  return Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    const application = yield* ApplicationState;
    // Keep reading the file identity even when idle, including out-of-band changes.
    const document = yield* storage.state();
    let inputs = {
      document,
      application: application.snapshot(),
      landing: yield* landingState(),
      toWake: yield* sessionsToWake(),
    };
    const now = yield* Clock.currentTimeMillis;
    const unchanged = previous !== undefined && sameInputs(previous, inputs);
    if (unchanged && now < nextPassAt) return;

    let withdrawn = true;
    if (!unchanged)
      for (const review of planWithdrawals(inputs, now)) {
        yield* withdrawReview(review).pipe(
          Effect.catch((error) => {
            withdrawn = false;
            return Effect.logWarning("Could not withdraw a review of work that lands", error);
          }),
        );
        inputs = { ...inputs, application: application.snapshot() };
      }

    const remaining: typeof pending = [];
    let next = Infinity;
    for (const candidate of unchanged ? pending : planReviews(inputs)) {
      const { review, todo, projectPath } = candidate;
      const { sessionId } = todo.input;
      if (review.availableAt !== undefined && now < review.availableAt) {
        next = Math.min(next, review.availableAt);
        remaining.push(candidate);
        continue;
      }
      let retry = false;
      yield* reviewDelegatedResult(
        todo,
        Effect.gen(function* () {
          const configuration = yield* ProjectSessionConfiguration;
          if (
            (yield* resolutionNamespace(sessionId, {
              cwd: review.workspacePath,
              activeRoot: configuration.sessionDirectory,
              resolvedRoot: configuration.resolvedSessionDirectory,
            })) === "resolved"
          ) {
            // Archive visibility is independent of these snapshots. Retry just this candidate.
            retry = true;
            return "skip" as const;
          }
          // Only suppress new merge prompts. Failures and outstanding requests still need review.
          const status =
            review.checkForChanges && !todo.owner.item.needsAttention
              ? yield* (yield* ManagedWorktrees)
                  .status(review.workspacePath)
                  .pipe(Effect.catch(() => Effect.succeed(undefined)))
              : undefined;
          const disposition =
            (yield* wasShown(sessionId, review)) ||
            (status &&
              status.record.projectPath === projectPath &&
              status.record.worktreePath === review.workspacePath &&
              status.aheadCount === 0 &&
              status.dirtyCount === 0 &&
              !status.merging &&
              !status.rebasing &&
              !status.landingOperationId)
              ? ("clean" as const)
              : ("review" as const);
          const latest = yield* storage.state();
          const currentInputs = {
            document: latest,
            application: application.snapshot(),
            landing: yield* landingState(),
            toWake: yield* sessionsToWake(),
          };
          if (sameInputs(inputs, currentInputs)) return disposition;
          // A new assignment, resolution, or landing may have won during the archive lookup.
          const relationship = latest.sessionPurposes?.find((item) => item.sessionId === sessionId);
          const current =
            relationship &&
            decision(
              relationship,
              latest,
              latest.autoMergeRequests?.filter((item) => item.sessionId === sessionId) ?? [],
              currentInputs.application,
              currentInputs.landing,
              currentInputs.toWake,
            );
          return relationship?.projectPath === projectPath &&
            current?.id === review.id &&
            current.workspacePath === review.workspacePath &&
            current.checkForChanges === review.checkForChanges &&
            current.reason === review.reason &&
            (current.availableAt === undefined || current.availableAt <= now)
            ? disposition
            : ("skip" as const);
        }),
      ).pipe(
        Effect.catch((error) => {
          retry = true;
          return Effect.logWarning("Could not surface delegated completion", error);
        }),
      );
      if (retry) {
        next = Math.min(next, now);
        remaining.push(candidate);
      }
    }
    // The next pass plans again what could not be withdrawn.
    previous = withdrawn ? inputs : undefined;
    pending = remaining;
    nextPassAt = next;
  }).pipe(Effect.withSpan("DelegatedCompletionReviews.reconcile"));
}
