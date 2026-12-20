import {
  Cause,
  Deferred,
  Effect,
  Exit,
  FiberMap,
  Option,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import type { SubagentHandleId } from "../../contracts/subagents/subagent-data";
import { SubagentError } from "../../contracts/subagents/subagent-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  SubagentCoordinator,
  markMetadataChanged,
  removeHandle,
  type SubagentCoordinatorState,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import type { SubagentHistory } from "../../services/storage/SubagentStorage";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { asSubagentError as asError } from "./subagent-error-message";
import { checkpoint, mutateHandle, requireHandle, workerTurnSettled } from "./subagentHandleState";
import { jsonValue, failHandle } from "./subagentCompletion";

const abortDirectChildren = Effect.fn("Subagents.abortDirectChildren")(function* (
  parentSessionId: string,
) {
  const coordinator = yield* SubagentCoordinator;
  const children = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()].filter(
    (handle) =>
      handle.parentSessionId === parentSessionId &&
      (handle.status === "queued" || handle.status === "running"),
  );
  yield* Effect.forEach(
    children,
    (child) =>
      mutateHandle(child.handleId, (current) => ({
        ...current,
        status: "aborted",
        streaming: false,
      })).pipe(
        Effect.andThen(
          child.runtimeHandle
            ? child.runtimeHandle.abort().pipe(asError("abort"), Effect.asVoid)
            : FiberMap.remove(coordinator.fibers, child.handleId),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
});

const releaseDirectChildren = Effect.fn("Subagents.releaseDirectChildren")(function* (
  parentSessionId: string,
): Effect.fn.Return<void, SubagentError, SubagentCoordinator | CakeSessionRuntimes> {
  const coordinator = yield* SubagentCoordinator;
  const children = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()].filter(
    (handle) => handle.parentSessionId === parentSessionId,
  );
  yield* Effect.forEach(children, (child) => releaseHandle(child), {
    concurrency: "unbounded",
    discard: true,
  });
});

export const abort = Effect.fn("Subagents.abort")(function* (
  parentSessionId: string,
  rawHandleId: string,
) {
  const handle = yield* requireHandle(parentSessionId, rawHandleId);
  if (handle.status !== "queued" && handle.status !== "running") return;
  const coordinator = yield* SubagentCoordinator;
  if (handle.privateSessionId) yield* abortDirectChildren(handle.privateSessionId);
  yield* mutateHandle(handle.handleId, (current) => ({
    ...current,
    status: "aborted",
    streaming: false,
  }));
  yield* checkpoint(handle.handleId);
  if (handle.status === "queued" || !handle.runtimeHandle) {
    yield* FiberMap.remove(coordinator.fibers, handle.handleId);
    // A queued fiber can be interrupted before its supervisor begins. Complete
    // the handle independently, without waiting for the parent's notification turn.
    yield* FiberMap.run(
      coordinator.fibers,
      handle.handleId,
      failHandle(handle.handleId, Cause.interrupt()),
    );
  } else yield* handle.runtimeHandle.abort().pipe(asError("abort"));
});

const releaseHandle = Effect.fn("Subagents.releaseHandle")(function* (
  handle: SubagentHandleState,
): Effect.fn.Return<void, SubagentError, SubagentCoordinator | CakeSessionRuntimes> {
  const coordinator = yield* SubagentCoordinator;
  if (handle.privateSessionId) yield* releaseDirectChildren(handle.privateSessionId);
  if (handle.runtimeHandle) yield* handle.runtimeHandle.abort().pipe(asError("close"));
  yield* Deferred.fail(
    handle.completion,
    new SubagentError({ operation: "close", message: "The subagent was closed" }),
  );
  yield* coordinator.checkpoints.withPermit(
    Effect.gen(function* () {
      // History membership resolves every release path (explicit, idle, parent and descendants).
      // Commit it before dropping any recovery/capability evidence; native history remains authoritative.
      const current =
        (yield* SubscriptionRef.get(coordinator.state)).handles.get(handle.handleId) ?? handle;
      const history: SubagentHistory = {
        handleId: current.handleId,
        privateSessionId: current.recovery.privateSessionId,
        parentSessionId: current.parentSessionId,
        parentWorkingDirectory: current.recovery.parentWorkingDirectory,
        anchorPartId: current.anchorPartId,
        workingDirectory: current.runtimeOptions.runtime.cwd,
        sessionDirectory: current.runtimeOptions.runtime.sessionDir,
        task: current.task,
        status:
          current.status === "queued" || current.status === "running" ? "aborted" : current.status,
        resolvedModel: current.resolvedModel,
        fastMode: current.fastMode,
      };
      if (current.recovery.title) Object.assign(history, { title: current.recovery.title });
      if (current.projectPath) Object.assign(history, { projectPath: current.projectPath });
      if (current.error !== undefined) Object.assign(history, { error: current.error });
      if (current.failurePhase !== undefined)
        Object.assign(history, { failurePhase: current.failurePhase });
      yield* coordinator.storage.history.update(history);
      yield* coordinator.storage.remove(handle.handleId);
      yield* SubscriptionRef.update(coordinator.state, (state) =>
        state.handles.has(handle.handleId)
          ? removeHandle(state, handle.handleId)
          : markMetadataChanged(state, current.parentSessionId),
      );
    }),
  );
  yield* FiberMap.remove(coordinator.fibers, handle.handleId);
  yield* Scope.close(handle.scope, Exit.void);
  yield* (yield* CakeSessionRuntimes)
    .forgetRecovery(handle.recovery.privateSessionId)
    .pipe(asError("close"));
});

export const close = Effect.fn("Subagents.close")(function* (
  parentSessionId: string,
  rawHandleId: string,
) {
  const handle = yield* requireHandle(parentSessionId, rawHandleId, false);
  yield* releaseHandle(handle);
  return jsonValue({ handleId: handle.handleId, closed: true });
});

/** A worker is busy while a turn is queued/running or its completion is still being delivered. */
const turnActive = (handle: SubagentHandleState) =>
  handle.status === "queued" ||
  handle.status === "running" ||
  handle.completionDisposition === "notifying";

const assertIdleTree = Effect.fn("Subagents.assertIdleTree")(function* (
  sessionIds: readonly string[],
  userResolve: boolean,
) {
  const coordinator = yield* SubagentCoordinator;
  const handles = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()];
  const parents = new Set(sessionIds);
  const owned = new Map<SubagentHandleId, SubagentHandleState>();
  const deliveryRecipients = new Set<string>();
  for (const parent of parents) {
    for (const handle of handles) {
      if (handle.parentSessionId !== parent) continue;
      if (userResolve ? !workerTurnSettled(handle) : turnActive(handle))
        return yield* new SubagentError({
          operation: "resolve",
          message: `Cannot resolve session ${parent} while subagent ${handle.handleId} has active work or an outcome being delivered`,
        });
      owned.set(handle.handleId, handle);
      if (handle.completionDisposition === "notifying") deliveryRecipients.add(parent);
      if (handle.privateSessionId) parents.add(handle.privateSessionId);
    }
  }
  return { owned, deliveryRecipients };
});

/** Only sidebar Resolve may retire an undelivered handoff. To-do Done keeps the strict check. */
export const assertParentIdle = Effect.fn("Subagents.assertParentIdle")(function* (
  parentSessionId: string,
  mode: "strict" | "user-resolve" = "strict",
) {
  yield* assertIdleTree([parentSessionId], mode === "user-resolve");
});

/**
 * Releases an expired worker only once it has no active turn. The idle check and removal are
 * one atomic state transition, so a follow-up cannot be claimed and then torn down mid-turn.
 */
export const expireWhenIdle = Effect.fn("Subagents.expireWhenIdle")(function* (
  handleId: SubagentHandleId,
) {
  const coordinator = yield* SubagentCoordinator;
  type Claim = "busy" | "gone" | SubagentHandleState;
  const claimIdle = SubscriptionRef.modify(
    coordinator.state,
    (state): readonly [Claim, SubagentCoordinatorState] => {
      const current = state.handles.get(handleId);
      if (!current) return ["gone", state];
      if (turnActive(current)) return ["busy", state];
      return [current, removeHandle(state, handleId)];
    },
  );
  const claimed = yield* SubscriptionRef.changes(coordinator.state).pipe(
    Stream.filter((state) => {
      const current = state.handles.get(handleId);
      return current === undefined || !turnActive(current);
    }),
    Stream.mapEffect(() => claimIdle),
    Stream.filter((claim) => claim !== "busy"),
    Stream.runHead,
  );
  if (Option.isSome(claimed) && claimed.value !== "gone") yield* releaseHandle(claimed.value);
});

export const abortParentChildren = Effect.fn("Subagents.abortParentChildren")(function* (
  parentSessionId: string,
) {
  const coordinator = yield* SubagentCoordinator;
  const handles = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()].filter(
    (handle) =>
      handle.parentSessionId === parentSessionId &&
      (handle.status === "queued" || handle.status === "running"),
  );
  yield* Effect.forEach(handles, (handle) => abort(parentSessionId, handle.handleId), {
    concurrency: "unbounded",
    discard: true,
  });
});

export const releaseParent = Effect.fn("Subagents.releaseParent")(function* (
  parentSessionId: string,
) {
  const coordinator = yield* SubagentCoordinator;
  const handles = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()].filter(
    (handle) => handle.parentSessionId === parentSessionId,
  );
  yield* Effect.forEach(handles, (handle) => close(parentSessionId, handle.handleId), {
    concurrency: "unbounded",
    discard: true,
  });
});

/** Retain worker history before retiring its handoff. Don't join delivery here:
 * it may be trying to admit input through the queue/family leases held by Resolve. */
export const releaseForUserResolution = Effect.fn("Subagents.releaseForUserResolution")(function* (
  sessionIds: readonly string[],
) {
  const families = yield* SessionFamilyStorage;
  const { owned, deliveryRecipients } = yield* assertIdleTree(sessionIds, true);
  let release = Effect.gen(function* () {
    const current = yield* assertIdleTree(sessionIds, true);
    if (
      [...current.deliveryRecipients].some((recipient) => !deliveryRecipients.has(recipient)) ||
      [...current.owned].some(
        ([id, handle]) => owned.get(id)?.inputAdmission !== handle.inputAdmission,
      )
    )
      return yield* new SubagentError({
        operation: "resolve",
        message: "The worker tree changed during Resolve. Check its work and retry.",
      });
    // Use the owned handles directly: a retry after history was written but
    // checkpoint removal failed must finish release, not reject it as read-only.
    for (const sessionId of sessionIds) yield* releaseDirectChildren(sessionId);
  });
  for (const handle of owned.values()) {
    // A sidebar follow-up does not take the parent's family/queue leases.
    // Don't allow it to requeue a worker after our final idle check.
    const guarded = handle.inputAdmission.withPermitsIfAvailable(1)(release);
    release = Effect.gen(function* () {
      if (Option.isNone(yield* guarded))
        return yield* new SubagentError({
          operation: "resolve",
          message: `Subagent ${handle.handleId} is accepting input. Check its work and retry Resolve.`,
        });
    });
  }
  for (const recipient of deliveryRecipients) {
    const guarded = families.withNoticeDeliveryIfAvailable(recipient, "subagent.resolve", release);
    release = Effect.gen(function* () {
      if (Option.isNone(yield* guarded))
        return yield* new SubagentError({
          operation: "resolve",
          message: `Cannot resolve session ${recipient} while a report handoff is committing. Retry when delivery settles.`,
        });
    });
  }
  yield* release;
});

/** Explicit ownership traversal only. Resolution/release never calls this operation. */
export const deleteOwned = Effect.fn("Subagents.deleteOwned")(function* (parentSessionId: string) {
  const coordinator = yield* SubagentCoordinator;
  const sessions = yield* CakeSessionRuntimes;
  const archive = yield* SessionArchiveStorage;
  const environment = yield* SubagentEnvironment;
  const visited = new Set<string>([parentSessionId]);
  const removeChildren = Effect.fn("Subagents.deleteOwnedChildren")(function* (
    parentId: string,
  ): Effect.fn.Return<void, SubagentError, SubagentCoordinator | CakeSessionRuntimes> {
    yield* releaseParent(parentId);
    // Include recovery records that could not be restored (unavailable parent, etc.).
    const owned = new Map(
      (yield* coordinator.storage.history.list())
        .filter((record) => record.parentSessionId === parentId)
        .map((record) => [record.handleId, record] as const),
    );
    for (const record of yield* coordinator.storage.list()) {
      if (record.parentSessionId !== parentId || owned.has(record.handleId)) continue;
      const sessionDirectory =
        record.privateSessionDirectory ??
        (yield* environment.location(record.workingDirectory).pipe(asError("deleteOwned")))
          .sessionDirectory;
      owned.set(record.handleId, { ...record, sessionDirectory });
    }
    for (const record of owned.values()) {
      if (visited.has(record.privateSessionId))
        return yield* new SubagentError({
          operation: "deleteOwned",
          message: "Invalid cyclic private-worker ownership; no identity was guessed.",
        });
      visited.add(record.privateSessionId);
      yield* removeChildren(record.privateSessionId);
      yield* archive
        .deleteAuxiliary(record.privateSessionId, {
          cwd: record.workingDirectory,
          activeRoot: record.sessionDirectory,
        })
        .pipe(asError("deleteOwned"));
      yield* sessions.forgetRecovery(record.privateSessionId).pipe(asError("deleteOwned"));
      yield* coordinator.storage.remove(record.handleId);
      yield* coordinator.storage.history.remove(record.handleId);
      yield* SubscriptionRef.update(coordinator.state, (state) =>
        markMetadataChanged(state, parentId),
      );
    }
  });
  yield* removeChildren(parentSessionId);
});
