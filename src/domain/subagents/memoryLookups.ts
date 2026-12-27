import {
  Deferred,
  Effect,
  Exit,
  FiberMap,
  Scope,
  Semaphore,
  Struct,
  SubscriptionRef,
} from "effect";
import type {
  MemoryRecallStarted,
  MemoryLookup,
} from "../../contracts/cake-chats/chat-memory-operations";
import type { UiPart, UtilityModel } from "../../contracts/conversations/session-contract";
import {
  SubagentError,
  SubagentHandleId,
  type SubagentResult,
} from "../../contracts/subagents/subagent-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import {
  SubagentCoordinator,
  removeHandle,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import { asSubagentError as asError } from "./subagent-error-message";
import { completeHandle, failHandle, jsonValue } from "./subagentCompletion";
import { checkpoint, claimHandle, mutateHandle } from "./subagentHandleState";
import { expireWhenIdle } from "./subagentLifetime";
import type { SubagentParentRuntime } from "./subagentTaskPreparation";

/**
 * Questions to a chat's memory that are answered in the background. Each is a subagent handle, so
 * it is delivered, stopped and recovered like any other, but the chat's memory does the work and
 * not a private session. A lookup only reads, so after a restart it can simply run again.
 */

const textPart = (role: "user" | "assistant", text: string) =>
  jsonValue({
    id: role === "user" ? "lookup-question" : "lookup-answer",
    kind: "text",
    role,
    text,
    status: "complete",
  } satisfies UiPart);
export const questionPart = (question: string) => textPart("user", question);

const run = Effect.fn("MemoryLookups.run")(function* (
  record: SubagentRecord,
  lookup: MemoryLookup,
  parent: SubagentParentRuntime,
  activate: Effect.Effect<void>,
) {
  const coordinator = yield* SubagentCoordinator;
  const sessions = yield* CakeSessionRuntimes;
  const { handleId, task, resolvedModel } = record;
  const scope = yield* Scope.make();
  return yield* Effect.gen(function* () {
    const chat = yield* sessions
      .acquire(parent.options)
      .pipe(Effect.provideService(Scope.Scope, scope), asError("start"));
    const { status, completionDisposition } = record;
    const undelivered =
      completionDisposition === "pending" || completionDisposition === "notifying";
    const delivered =
      !undelivered ||
      (status === "complete" &&
        chat.inputReceipt !== undefined &&
        (yield* chat.inputReceipt(record.completionId).pipe(asError("start"))) !== undefined);
    const failed = status === "error" || status === "aborted";
    const question = questionPart(task);
    const result: Omit<SubagentResult, "status" | "parts"> = {
      handleId,
      task,
      resolvedModel,
      fastMode: false,
      streaming: false,
    };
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
      // Only its directories are used. There is no session to open with it.
      runtimeOptions: {
        profile: { _tag: "SubagentSession" },
        runtime: { ...parent.options.runtime, sessionId: record.privateSessionId },
      },
      parentRuntime: chat,
      inputReferences: [],
      messageReferences: [],
      status: delivered || failed ? status : "queued",
      ...(record.error === undefined ? null : { error: record.error }),
      activityRevision: 0,
      streaming: false,
      parts: [question],
      waiters: 0,
      completionDisposition: delivered
        ? undelivered
          ? "notified"
          : completionDisposition
        : "pending",
    };
    yield* claimHandle(handle);
    yield* checkpoint(handleId);
    const answer = Effect.gen(function* () {
      if (!chat.lookUp)
        return yield* new SubagentError({
          operation: "lookUp",
          message: "This chat has no memory to look things up in.",
        });
      yield* mutateHandle(handleId, (current) => ({ ...current, status: "running" }));
      yield* checkpoint(handleId);
      const { provider, modelId, thinkingLevel } = resolvedModel;
      const text = yield* chat
        .lookUp(lookup, { provider, modelId, thinkingLevel })
        .pipe(asError("lookUp"));
      yield* completeHandle(handleId, {
        ...result,
        status: "complete",
        parts: [question, textPart("assistant", text)],
      });
    });
    const work = failed
      ? completeHandle(handleId, {
          ...result,
          status,
          parts: [question],
          error: record.error ?? "The lookup was stopped.",
        })
      : answer;
    if (!delivered)
      yield* FiberMap.run(
        coordinator.fibers,
        handleId,
        activate.pipe(
          Effect.andThen(work),
          Effect.catchCause((cause) => failHandle(handleId, cause)),
        ),
      );
    // Nothing can follow the answer, so its handle makes room as soon as the chat has it. A
    // stopped lookup is idle before it has a result to deliver.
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

export const startLookup = Effect.fn("MemoryLookups.start")(function* (
  lookup: MemoryLookup,
  model: UtilityModel,
  parent: SubagentParentRuntime,
  anchorPartId = `subagent-${crypto.randomUUID()}`,
) {
  const { parentSessionId, workingDirectory, options } = parent;
  const handleId = SubagentHandleId.make(crypto.randomUUID());
  yield* run(
    {
      handleId,
      privateSessionId: crypto.randomUUID(),
      privateSessionDirectory: options.runtime.sessionDir,
      parentSessionId,
      parentProfile: "CakeChatSession",
      parentWorkingDirectory: workingDirectory,
      parentSessionDirectory: options.runtime.sessionDir,
      anchorPartId,
      workingDirectory,
      task: lookup.question.question,
      allowMutations: false,
      resolvedModel: {
        ...Struct.pick(model, ["provider", "modelId", "thinkingLevel"]),
        requested: "exact",
        source: "exact",
        fallbacks: [],
      },
      fastMode: false,
      tools: [],
      inputReferences: [],
      messageReferences: [],
      continuation: "resume",
      notifyOnCompletion: true,
      completionId: crypto.randomUUID(),
      completionDisposition: "pending",
      status: "queued",
      pendingInputs: [],
      lookup,
    },
    lookup,
    parent,
    Effect.void,
  );
  return { status: "started", handleId } satisfies MemoryRecallStarted;
});

/** Delivers what a restart interrupted. An answer that got lost is looked up again. */
export const resumeLookup = (
  record: SubagentRecord,
  lookup: MemoryLookup,
  parent: SubagentParentRuntime,
  activate: Effect.Effect<void>,
) => run(record, lookup, parent, activate);
