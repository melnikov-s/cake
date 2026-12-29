import { Effect, Ref, Schema, Struct, SubscriptionRef } from "effect";
import { SubagentError, SubagentHandleId } from "../../contracts/subagents/subagent-data";
import {
  SubagentCoordinator,
  insertHandle,
  updateHandle,
  workerResolutionFenced,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import type { RuntimeRecoveryInput } from "../../services/storage/RuntimeRecoveryStorage";

export const MAX_HANDLES_PER_PARENT = 8;

/** Registers a new handle, unless its parent has too many or is being resolved. */
export const claimHandle = Effect.fn("Subagents.claimHandle")(function* (
  handle: SubagentHandleState,
) {
  const coordinator = yield* SubagentCoordinator;
  const inserted = yield* SubscriptionRef.modify(coordinator.state, (state) => {
    const owned = [...state.handles.values()].filter(
      (item) => item.parentSessionId === handle.parentSessionId,
    ).length;
    if (workerResolutionFenced(state, handle.parentSessionId)) return ["resolving", state] as const;
    if (owned >= MAX_HANDLES_PER_PARENT) return ["capacity", state] as const;
    return ["inserted", insertHandle(state, handle)] as const;
  });
  if (inserted !== "inserted")
    return yield* new SubagentError({
      operation: "start",
      message:
        inserted === "resolving"
          ? "Cannot start a worker while its parent is resolving."
          : `An agent may own at most ${MAX_HANDLES_PER_PARENT} subagent handles.`,
    });
});

/** Adds an accepted input to the run in progress. */
export const withInput = (
  recovery: SubagentRecord,
  input: RuntimeRecoveryInput,
): SubagentRecord => ({
  ...recovery,
  pendingInputs: [...recovery.pendingInputs, input],
  runInputIds: [
    ...(recovery.runInputIds ?? recovery.pendingInputs.map(({ turnId }) => turnId)),
    input.turnId,
  ],
});

/** Takes back an input that never ran, so the run owes no answer to it. */
export const withoutInput = (recovery: SubagentRecord, turnId?: string): SubagentRecord => ({
  ...recovery,
  pendingInputs: recovery.pendingInputs.filter((input) => input.turnId !== turnId),
  ...(recovery.runInputIds
    ? { runInputIds: recovery.runInputIds.filter((id) => id !== turnId) }
    : null),
});

export const mutateHandle = Effect.fn("Subagents.mutateHandle")(function* (
  handleId: SubagentHandleId,
  update: (handle: SubagentHandleState) => SubagentHandleState,
) {
  const coordinator = yield* SubagentCoordinator;
  yield* SubscriptionRef.update(coordinator.state, (state) =>
    updateHandle(state, handleId, (handle) => {
      const next = update(handle);
      return next === handle ? handle : { ...next, activityRevision: handle.activityRevision + 1 };
    }),
  );
});

export const workerTurnSettled = (handle: SubagentHandleState) =>
  handle.status !== "queued" &&
  handle.status !== "running" &&
  !handle.streaming &&
  handle.recovery.pendingInputs.length === 0 &&
  // Abort marks the status before its supervisor settles the actual turn.
  (handle.result !== undefined || (handle.hydrate !== undefined && !handle.runtimeHandle));

export const checkpoint = Effect.fn("Subagents.checkpoint")(function* (
  handleId: SubagentHandleId,
  notifiedCompletionId?: string,
) {
  const coordinator = yield* SubagentCoordinator;
  yield* coordinator.checkpoints.withPermit(
    Effect.gen(function* () {
      if (yield* Ref.get(coordinator.shuttingDown)) return;
      const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
      if (!handle) return;
      const record = Struct.omit(handle.recovery, ["error", "failurePhase"]);
      const notify =
        notifiedCompletionId !== undefined &&
        handle.recovery.completionId === notifiedCompletionId &&
        handle.completionDisposition === "notifying";
      yield* coordinator.storage.update({
        ...record,
        status: handle.status,
        completionDisposition: notify ? "notified" : handle.completionDisposition,
        inputReferences: handle.inputReferences,
        messageReferences: handle.messageReferences,
        ...(handle.error === undefined ? null : { error: handle.error }),
        ...(handle.failurePhase === undefined ? null : { failurePhase: handle.failurePhase }),
      });
      // A retryable storage failure must not unblock follow-up before the handoff
      // is checkpointed. Keep the state change under the same checkpoint permit.
      if (notify)
        yield* mutateHandle(handleId, (current) =>
          current.recovery.completionId === notifiedCompletionId &&
          current.completionDisposition === "notifying"
            ? { ...current, completionDisposition: "notified" }
            : current,
        );
    }),
  );
});

export const requireHandle = Effect.fn("Subagents.requireHandle")(function* (
  parentSessionId: string,
  handleId: string,
  hydrate = true,
) {
  const decoded = yield* Schema.decodeUnknownEffect(SubagentHandleId)(handleId).pipe(
    Effect.mapError(
      () => new SubagentError({ operation: "handle", message: "That subagent handle is invalid" }),
    ),
  );
  const coordinator = yield* SubagentCoordinator;
  const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(decoded);
  const released = yield* coordinator.storage.history.get(decoded);
  if (released?.parentSessionId === parentSessionId)
    return yield* new SubagentError({
      operation: "handle",
      message: "This subagent has been released. Its saved conversation is read-only.",
    });
  if (!handle) {
    // A failed startup preflight retains saved handles instead of pretending
    // they never existed. Surface storage repair evidence to the caller too.
    const saved = yield* coordinator.storage.get(decoded);
    if (saved?.parentSessionId === parentSessionId)
      return yield* new SubagentError({
        operation: "handle",
        message:
          "This saved worker has not been restored. Repair the recovery metadata reported at startup and restart Cake before using this handle.",
      });
  }
  if (!handle || handle.parentSessionId !== parentSessionId)
    return yield* new SubagentError({
      operation: "handle",
      message: "That subagent handle does not belong to this parent session",
    });
  if (hydrate && handle.hydrate) {
    yield* handle.hydrate;
    return (yield* SubscriptionRef.get(coordinator.state)).handles.get(decoded) ?? handle;
  }
  return handle;
});

/** Nobody can talk to a background job, and its result arrives by itself. */
export const refuseJob = ({ recovery }: SubagentHandleState, operation: string) => {
  const message = recovery.lookup
    ? "This is a memory lookup. Its answer arrives as its own message, and it takes no messages. Use memory.recall for another question, or subagents.abort to stop it."
    : recovery.widgetBuild
      ? "This is a widget build. Its result arrives as its own message, and it takes no messages. Change a finished widget with artifacts.replace, or use subagents.abort to stop the build."
      : undefined;
  return message ? Effect.fail(new SubagentError({ operation, message })) : Effect.void;
};

export const requireHandleById = Effect.fn("Subagents.requireHandleById")(function* (
  handleId: SubagentHandleId,
) {
  const coordinator = yield* SubagentCoordinator;
  const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
  if (!handle)
    return yield* new SubagentError({ operation: "handle", message: "That subagent is closed" });
  return handle;
});
