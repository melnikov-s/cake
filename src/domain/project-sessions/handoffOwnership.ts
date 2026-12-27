import { Effect, Option, SubscriptionRef } from "effect";
import {
  ProjectSessionError,
  type ProjectSessionSummary,
} from "../../contracts/project-sessions/project-session-data";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { inheritTaskInputProtection } from "../conversations/taskInputs";
import { handoffOwner, handoffSession } from "../projects/projectTodos";

const error = (message: string) => new ProjectSessionError({ operation: "handoff", message });
const asError = Effect.mapError((cause: { readonly message: string }) => error(cause.message));

/** Called inside the source's exclusive handoff admission. Don't move an owner, release
 * a hold, or cancel a declaration until the successor binding has actually committed. */
export const prepareOwnership = Effect.fn("ProjectSessions.prepareOwnership")(function* (
  source: ProjectSessionSummary,
  successorId: string,
) {
  const { sessionId, workingDirectory } = source;
  // Even read attempts may retry after a plan refusal. Check the durable projection,
  // not the filtered list of visible reminders, while schedule admission is excluded.
  const schedules = yield* Effect.serviceOption(ScheduledMessages);
  if (
    Option.isSome(schedules) &&
    schedules.value
      .snapshot()
      .messages.some(
        (message) =>
          message.targetSessionId === sessionId || message.pendingOccurrenceSessionId === sessionId,
      )
  )
    return yield* error("Cancel or finish scheduled messages for this session before handing off.");
  const state = yield* (yield* SessionFamilyStorage).state();
  if (
    state.turns.some(
      (turn) =>
        !turn.reported && (turn.sessionId === sessionId || turn.senderSessionId === sessionId),
    ) ||
    state.spawnedSessions.some((spawn) => spawn.sessionId === sessionId && !spawn.handoffSettled) ||
    state.deferredReferences?.some((report) => report.recipientSessionId === sessionId) ||
    state.passiveNotices?.some(
      (notice) => notice.recipientSessionId === sessionId && !notice.delivered,
    )
  )
    return yield* error("Finish pending requests, reports and notices before handing off.");
  if (
    state.autoMergeRequests?.some(
      (request) =>
        (request.sessionId === sessionId || request.workspacePath === workingDirectory) &&
        (request.state === "landing" || request.state === "pending" || request.state === "ready"),
    )
  )
    return yield* error("Revoke merge readiness or finish landing before handing off.");
  const coordinator = yield* Effect.serviceOption(WorktreeLandingCoordinator);
  const operation = Option.isSome(coordinator)
    ? (yield* SubscriptionRef.get(coordinator.value.state)).operations.get(workingDirectory)
    : undefined;
  const record = (yield* (yield* ManagedWorktrees).records()).find(
    (item) => item.worktreePath === workingDirectory,
  );
  if (
    (operation &&
      (operation.cancellationRequested ||
        !["complete", "failed", "landed"].includes(operation.phase))) ||
    (record && Option.isNone(coordinator)) ||
    (source.worktreeName && !record) ||
    record?.pendingStrategy ||
    record?.pendingLandingOperationId ||
    record?.pendingAutomaticLanding ||
    record?.pendingLandedSourceCommit ||
    record?.resolveAfterLanding ||
    record?.retiringSourceCommit ||
    (record?.state && record.state !== "active")
  )
    return yield* error(
      "Finish or cancel the worktree operation before handing off an active checkout.",
    );
  yield* handoffOwner(sessionId);
  yield* inheritTaskInputProtection(sessionId, successorId);
}, asError);

/** The pending binding is the recovery record. Both stores can be replayed before opening
 * successor writes; no workflow metadata is inferred from the new native transcript. */
export const finishOwnership = Effect.fn("ProjectSessions.finishOwnership")(function* (
  sourceId: string,
  successorId: string,
) {
  yield* handoffSession(sourceId, successorId);
  yield* (yield* SessionFamilyStorage).handoffOwnership(sourceId, successorId);
  yield* (yield* SessionBindingStorage).updateMetadata(successorId, { handoffPending: false });
}, asError);

export const recoverOwnership = Effect.fn("ProjectSessions.recoverOwnership")(function* () {
  for (const binding of yield* (yield* SessionBindingStorage).list())
    if (binding.handoffPending && binding.handoffFrom)
      yield* finishOwnership(binding.handoffFrom, binding.sessionId);
});
