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
import {
  RuntimeRecoveryStorage,
  type RuntimeRecoveryInput,
} from "../../services/storage/RuntimeRecoveryStorage";
import type { SessionResolutionTarget } from "../../services/integrations/CakeSessionRuntimes";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { asSubagentError as asError } from "./subagent-error-message";
import { checkpoint, mutateHandle, requireHandle } from "./subagentHandleState";
import { completionReport, jsonValue, failHandle } from "./subagentCompletion";

/** Whether stopping this worker would end only the user's work. */
const stopsAlone = (handle: SubagentHandleState) =>
  handle.runtimeHandle?.checkStop?.().pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  ) ?? Effect.succeed(true);

/** Ends a worker that waits for its turn. Its fiber can be interrupted before its supervisor
 * begins, so the handle is completed independently, without waiting for the parent's
 * notification turn. */
const settleUnstarted = Effect.fn("Subagents.settleUnstarted")(function* (
  handleId: SubagentHandleId,
) {
  const { fibers } = yield* SubagentCoordinator;
  yield* FiberMap.remove(fibers, handleId);
  yield* FiberMap.run(fibers, handleId, failHandle(handleId, Cause.interrupt()));
});

const abortDirectChildren = Effect.fn("Subagents.abortDirectChildren")(function* (
  parentSessionId: string,
) {
  const coordinator = yield* SubagentCoordinator;
  const active = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()].filter(
    (handle) =>
      handle.parentSessionId === parentSessionId &&
      (handle.status === "queued" || handle.status === "running"),
  );
  // Stopping the parent confirmed nothing about other people's work in a child. It keeps running.
  const children = yield* Effect.filter(active, stopsAlone);
  yield* Effect.forEach(
    children,
    (child) =>
      mutateHandle(child.handleId, (current) => ({
        ...current,
        status: "aborted",
        streaming: false,
      })).pipe(
        Effect.andThen(
          child.status === "queued" || !child.runtimeHandle
            ? settleUnstarted(child.handleId)
            : child.runtimeHandle.abort().pipe(asError("abort"), Effect.asVoid),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
});

const releaseDirectChildren = Effect.fn("Subagents.releaseDirectChildren")(function* (
  parentSessionId: string,
  parked?: ReadonlyMap<string, readonly RuntimeRecoveryInput[]>,
): Effect.fn.Return<void, SubagentError, SubagentCoordinator | CakeSessionRuntimes> {
  const coordinator = yield* SubagentCoordinator;
  const children = [...(yield* SubscriptionRef.get(coordinator.state)).handles.values()].filter(
    (handle) => handle.parentSessionId === parentSessionId,
  );
  yield* Effect.forEach(children, (child) => releaseHandle(child, parked), {
    concurrency: "unbounded",
    discard: true,
  });
});

export const abort = Effect.fn("Subagents.abort")(function* (
  parentSessionId: string,
  rawHandleId: string,
  confirmSharedRun?: string,
  by?: "parent",
) {
  const handle = yield* requireHandle(parentSessionId, rawHandleId);
  if (handle.status !== "queued" && handle.status !== "running") return;
  // Ask before anything below marks this worker or its children as stopped.
  if (handle.status === "running" && handle.runtimeHandle?.checkStop)
    yield* handle.runtimeHandle.checkStop(confirmSharedRun).pipe(asError("abort"));
  if (handle.privateSessionId) yield* abortDirectChildren(handle.privateSessionId);
  yield* mutateHandle(handle.handleId, (current) => ({
    ...current,
    status: "aborted",
    streaming: false,
    ...(by === "parent" && !current.recovery.lookup
      ? { recovery: { ...current.recovery, stoppedByParent: true as const } }
      : null),
  }));
  yield* checkpoint(handle.handleId);
  if (handle.status === "queued" || !handle.runtimeHandle) yield* settleUnstarted(handle.handleId);
  else yield* handle.runtimeHandle.abort(undefined, confirmSharedRun).pipe(asError("abort"));
});

const releaseHandle = Effect.fn("Subagents.releaseHandle")(function* (
  handle: SubagentHandleState,
  parked?: ReadonlyMap<string, readonly RuntimeRecoveryInput[]>,
): Effect.fn.Return<void, SubagentError, SubagentCoordinator | CakeSessionRuntimes> {
  const coordinator = yield* SubagentCoordinator;
  if (handle.privateSessionId) yield* releaseDirectChildren(handle.privateSessionId, parked);
  // Letting go of a worker never ends a run that other people are using. It goes on without Cake.
  if (!parked && handle.runtimeHandle && (yield* stopsAlone(handle)))
    yield* handle.runtimeHandle.abort().pipe(asError("close"));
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
      if (current.recovery.lookup) Object.assign(history, { fromMemory: true });
      if (current.recovery.widgetBuild) Object.assign(history, { builtWidget: true });
      if (current.recovery.title) Object.assign(history, { title: current.recovery.title });
      if (current.projectPath) Object.assign(history, { projectPath: current.projectPath });
      if (current.error !== undefined) Object.assign(history, { error: current.error });
      if (current.failurePhase !== undefined)
        Object.assign(history, { failurePhase: current.failurePhase });
      if (parked) {
        const inputs = parked.get(current.recovery.privateSessionId) ?? [];
        const old =
          (yield* coordinator.storage.history.get(current.handleId))?.withdrawnInputs ?? [];
        const drafts = new Map(
          [...old, ...current.recovery.pendingInputs, ...inputs].map((input) => [
            input.turnId,
            input,
          ]),
        );
        if (drafts.size) Object.assign(history, { withdrawnInputs: [...drafts.values()] });
      }
      if (parked && current.result && current.completionDisposition === "notifying")
        Object.assign(history, {
          retainedReport: completionReport(current.recovery, current.result),
        });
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

export const clearWorkerResolutionFence = Effect.fn("Subagents.clearWorkerResolutionFence")(
  function* (root: string) {
    const coordinator = yield* SubagentCoordinator;
    yield* SubscriptionRef.update(coordinator.state, (state) => {
      if (!state.resolutionFences?.has(root)) return state;
      const resolutionFences = new Map(state.resolutionFences);
      resolutionFences.delete(root);
      return { ...state, resolutionFences };
    });
  },
);

/** Test and fence the entire worker tree before Resolve writes anything.
 * Notification fibers never own the fence, and Resolve never calls Stop on a worker. */
export const withIdleWorkersForResolution = Effect.fn("Subagents.withIdleWorkersForResolution")(
  function* <A, E, R>(
    sessionIds: readonly string[],
    use: (release: Effect.Effect<void, SubagentError>) => Effect.Effect<A, E, R>,
  ) {
    const root = sessionIds[0];
    if (!root) return yield* use(Effect.void);
    const coordinator = yield* SubagentCoordinator;
    const sessions = yield* CakeSessionRuntimes;
    const families = yield* SessionFamilyStorage;
    const recovery = yield* Effect.serviceOption(RuntimeRecoveryStorage);
    const blocked = (handle: SubagentHandleState) =>
      new SubagentError({
        operation: "resolve",
        message: `Session ${handle.parentSessionId}: subagent ${handle.handleId} has active work. Wait for it to finish before resolving.`,
      });
    return yield* Effect.acquireUseRelease(
      SubscriptionRef.modify(coordinator.state, (state) => {
        const parents = new Set(sessionIds);
        const owned: SubagentHandleState[] = [];
        for (const parent of parents) {
          for (const handle of state.handles.values()) {
            if (handle.parentSessionId !== parent) continue;
            if (handle.privateSessionId) parents.add(handle.privateSessionId);
            owned.push(handle);
          }
        }
        const starting = owned.find((handle) => handle.dispatching);
        return [
          { owned, starting },
          starting
            ? state
            : {
                ...state,
                resolutionFences: new Map(state.resolutionFences).set(root, parents),
              },
        ] as const;
      }),
      ({ owned, starting }) =>
        Effect.gen(function* () {
          if (starting) return yield* blocked(starting);
          const queues: SessionResolutionTarget[] = [];
          for (const handle of owned) {
            const target = {
              sessionId: handle.recovery.privateSessionId,
              workingDirectory: handle.runtimeOptions.runtime.cwd,
              sessionDirectory: handle.runtimeOptions.runtime.sessionDir,
              profile: "SubagentSession" as const,
            };
            const status = handle.runtimeHandle ? yield* sessions.currentStatus(target) : undefined;
            if (
              (!handle.runtimeHandle && handle.streaming) ||
              status?.streaming ||
              status?.writing ||
              (handle.runtimeHandle && (yield* sessions.executingTurnIds(target)).length)
            )
              return yield* blocked(handle);
            if (status?.pending) queues.push(target);
          }
          const workerResolution = queues.length
            ? yield* sessions.prepareResolution(queues).pipe(asError("resolve"))
            : undefined;
          const release = Effect.gen(function* () {
            if (workerResolution)
              yield* workerResolution.withdraw(Effect.void).pipe(asError("resolve"));
            const parked = new Map<string, readonly RuntimeRecoveryInput[]>();
            for (const target of queues) {
              if (Option.isNone(recovery))
                return yield* new SubagentError({
                  operation: "close",
                  message: "Worker recovery storage is unavailable",
                });
              const record = yield* recovery.value.get(target.sessionId).pipe(asError("close"));
              if (record?.withdrawnInputs) parked.set(target.sessionId, record.withdrawnInputs);
            }
            for (const handle of owned) {
              const current = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
                handle.handleId,
              );
              if (
                current?.result &&
                current.completionDisposition === "notifying" &&
                sessionIds.includes(current.parentSessionId)
              )
                yield* families
                  .deferReferenceNotice(completionReport(current.recovery, current.result))
                  .pipe(asError("resolve"));
            }
            for (const id of sessionIds)
              yield* releaseDirectChildren(id, parked).pipe(
                Effect.provideService(SubagentCoordinator, coordinator),
                Effect.provideService(CakeSessionRuntimes, sessions),
              );
          });
          return yield* use(release);
        }).pipe(Effect.scoped),
      ({ starting }) =>
        Effect.gen(function* () {
          if (starting) return;
          // The family lock still belongs to Resolve. A failed write after the
          // durable fence committed must not release queued workers on this process.
          const state = yield* families.state().pipe(Effect.result);
          if (state._tag === "Failure") {
            yield* Effect.logWarning(
              "Keeping worker admission fenced; cannot read Resolve state",
              state.failure,
            );
            return;
          }
          if (!state.success.pendingWithdrawals?.some((id) => sessionIds.includes(id)))
            yield* clearWorkerResolutionFence(root).pipe(
              Effect.provideService(SubagentCoordinator, coordinator),
            );
        }),
    );
  },
);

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
