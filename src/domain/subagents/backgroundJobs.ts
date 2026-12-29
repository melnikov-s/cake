import { Deferred, Effect, Exit, FiberMap, Scope, Semaphore, SubscriptionRef } from "effect";
import type { SubagentError, SubagentResult } from "../../contracts/subagents/subagent-data";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
  type CakeSessionRuntimeAcquireOptions,
} from "../../services/integrations/CakeSessionRuntimes";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import {
  SubagentCoordinator,
  removeHandle,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import type { SubagentControlRequirements } from "./subagentControl";
import { asSubagentError as asError } from "./subagent-error-message";
import { completeHandle, failHandle } from "./subagentCompletion";
import { checkpoint, claimHandle } from "./subagentHandleState";
import { expireWhenIdle } from "./subagentLifetime";
import type { SubagentParentRuntime } from "./subagentTaskPreparation";

/**
 * Work that Cake does in the background for one conversation, without a worker that anyone can
 * talk to. Each is a subagent handle, so it is shown, delivered, stopped and recovered like one.
 */
export interface BackgroundJob {
  readonly record: SubagentRecord;
  readonly parent: SubagentParentRuntime;
  /** Where the job's own session is saved, if it has one. */
  readonly runtimeOptions: CakeSessionRuntimeAcquireOptions;
  /** Shown before the job has reported anything itself. */
  readonly parts: SubagentResult["parts"];
  /** Completes the handle, or fails. */
  readonly work: (
    chat: CakeSessionHandle,
  ) => Effect.Effect<void, SubagentError, SubagentControlRequirements>;
  /** Says why a job that failed or was stopped before a restart has no result. */
  readonly stopped: string;
  readonly activate?: Effect.Effect<void>;
}

/** What every result of the job says. */
export const jobResult = ({
  handleId,
  task,
  resolvedModel,
}: SubagentRecord): Omit<SubagentResult, "status" | "parts"> => ({
  handleId,
  task,
  resolvedModel,
  fastMode: false,
  streaming: false,
});

export const runBackgroundJob = Effect.fn("BackgroundJobs.run")(function* ({
  record,
  parent,
  runtimeOptions,
  parts,
  work,
  stopped,
  activate = Effect.void,
}: BackgroundJob) {
  const coordinator = yield* SubagentCoordinator;
  const sessions = yield* CakeSessionRuntimes;
  const { handleId, task, resolvedModel, status, completionDisposition } = record;
  const scope = yield* Scope.make();
  yield* Effect.gen(function* () {
    const chat = yield* sessions
      .acquire(parent.options)
      .pipe(Effect.provideService(Scope.Scope, scope), asError("start"));
    const undelivered =
      completionDisposition === "pending" || completionDisposition === "notifying";
    const delivered =
      !undelivered ||
      (status === "complete" &&
        chat.inputReceipt !== undefined &&
        (yield* chat.inputReceipt(record.completionId).pipe(asError("start"))) !== undefined);
    const failed = status === "error" || status === "aborted";
    const handle: SubagentHandleState = {
      handleId,
      recovery: record,
      parentSessionId: record.parentSessionId,
      anchorPartId: record.anchorPartId,
      workingDirectory: record.workingDirectory,
      task,
      resolvedModel,
      tools: [],
      fastMode: false,
      scope,
      inputAdmission: yield* Semaphore.make(1),
      completion: yield* Deferred.make<SubagentResult, SubagentError>(),
      runtimeOptions,
      parentRuntime: chat,
      inputReferences: [],
      messageReferences: [],
      status: delivered || failed ? status : "queued",
      ...(record.error === undefined ? null : { error: record.error }),
      activityRevision: 0,
      streaming: false,
      parts,
      waiters: 0,
      completionDisposition: delivered
        ? undelivered
          ? "notified"
          : completionDisposition
        : "pending",
    };
    yield* claimHandle(handle);
    yield* checkpoint(handleId);
    const settle = failed
      ? completeHandle(handleId, {
          ...jobResult(record),
          status,
          parts,
          error: record.error ?? stopped,
        })
      : work(chat);
    if (!delivered)
      yield* FiberMap.run(
        coordinator.fibers,
        handleId,
        activate.pipe(
          Effect.andThen(settle),
          Effect.catchCause((cause) => failHandle(handleId, cause)),
        ),
      );
    // Nothing can follow the result, so its handle makes room as soon as the chat has it. A
    // stopped job is idle before it has a result to deliver.
    yield* (delivered ? Effect.void : Effect.ignore(Deferred.await(handle.completion))).pipe(
      Effect.andThen(expireWhenIdle(handleId)),
      Effect.forkIn(coordinator.scope),
    );
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit)
        ? SubscriptionRef.update(coordinator.state, (state) => removeHandle(state, handleId)).pipe(
            Effect.andThen(FiberMap.remove(coordinator.fibers, handleId)),
            Effect.andThen(Scope.close(scope, Exit.void)),
          )
        : Effect.void,
    ),
  );
});
