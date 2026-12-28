import {
  Deferred,
  Effect,
  Exit,
  FiberMap,
  RcMap,
  Ref,
  Schema,
  Scope,
  SubscriptionRef,
  Stream,
} from "effect";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import type { ParentContinuation } from "../../contracts/conversations/parent-continuation";
import {
  SubagentError,
  SubagentHandleId,
  type SubagentResult,
} from "../../contracts/subagents/subagent-data";
import {
  SubagentCoordinator,
  workerResolutionFenced,
  queuedWorkerInputId,
  updateHandle,
  type SubagentHandleState,
  type SubagentCoordinatorState,
} from "../../services/subagents/SubagentCoordinator";
import type { RuntimeRecoveryInput } from "../../services/storage/RuntimeRecoveryStorage";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import type { AttachmentReadInput } from "../../contracts/conversations/attachment-reference-control";
import { asSubagentError as asError } from "./subagent-error-message";
import {
  checkpoint,
  mutateHandle,
  refuseLookup,
  requireHandle,
  withInput,
  withoutInput,
  workerTurnSettled,
} from "./subagentHandleState";
import {
  delegatedMessage,
  forwardInputs,
  forwardMessages,
  withInputReferences,
  withMessageReferences,
} from "./subagentTaskPreparation";
import {
  jsonValue,
  projectParts,
  parentResult,
  completeHandle,
  failHandle,
  settleCompletionForFollowUp,
} from "./subagentCompletion";
import { executeFirstTurn, noConversation, observeTurn } from "./subagentExecution";

const hasRetainableReport = (handle: SubagentHandleState) =>
  handle.parentRuntime?.profile === "ProjectSession" &&
  handle.completionDisposition === "notifying" &&
  workerTurnSettled(handle);

type InputAdmission =
  | { readonly kind: "closed" | "busy" | "draining" }
  | { readonly kind: "report"; readonly handle: SubagentHandleState }
  | {
      readonly kind: "accepted";
      readonly handle: SubagentHandleState;
      readonly active: boolean;
      readonly input: RuntimeRecoveryInput;
    };

/** An unsupported or rejected delivery must not leave the drain observer
 * waiting for a settlement that can never arrive. */
const rollbackInput = Effect.fn("Subagents.rollbackInput")(function* (
  handleId: SubagentHandleId,
  turnId: string,
) {
  yield* mutateHandle(handleId, (current) => ({
    ...current,
    recovery: withoutInput(current.recovery, turnId),
  }));
  yield* checkpoint(handleId);
});

export const prompt = Effect.fn("Subagents.prompt")(function* (
  parentSessionId: string,
  rawHandleId: string,
  text: string,
  delivery: "prompt" | "follow-up",
  background = false,
  inputRefs?: readonly string[],
  messageRefs?: readonly string[],
  continuation?: ParentContinuation,
  author: "user" | "assistant" = "user",
  userInput?: { turnId: string; markdown: boolean },
) {
  const owner = yield* requireHandle(parentSessionId, rawHandleId);
  yield* refuseLookup(owner, delivery);
  const normalized = text.trim();
  if (!normalized)
    return yield* new SubagentError({ operation: delivery, message: "Prompt text is required" });
  const coordinator = yield* SubagentCoordinator;
  const { handle, active } = yield* owner.inputAdmission.withPermit(
    Effect.gen(function* () {
      const handle = yield* requireHandle(parentSessionId, rawHandleId);
      if (
        (handle.status === "queued" || handle.status === "running") &&
        delivery === "prompt" &&
        !userInput
      )
        return yield* new SubagentError({
          operation: delivery,
          message:
            "That subagent already has active work; use subagents.follow-up to queue an update",
        });
      const integration = handle.resolvedModel.integration;
      const canQueue =
        !integration ||
        (yield* (yield* IntegrationRegistry).get(integration).pipe(asError(delivery))).capabilities
          ?.queue === true;
      if (!canQueue && (handle.status === "queued" || handle.status === "running"))
        return yield* new SubagentError({
          operation: delivery,
          message: "This worker integration does not support queuing updates during active work.",
        });
      const idle = handle.status !== "queued" && handle.status !== "running";
      if (idle && !handle.runtimeHandle && !handle.recovery.unstartedTask)
        return yield* new SubagentError({ operation: delivery, message: noConversation });
      if (idle && !canQueue && handle.recovery.unstartedTask)
        return yield* new SubagentError({
          operation: delivery,
          message:
            "This subagent never had its first turn, and its integration can't queue a follow-up behind the task. Start a new subagent with the full task.",
        });
      const inputReferences = yield* forwardInputs(handle.attachmentAccess, inputRefs);
      const messageReferences = yield* forwardMessages(handle.messageAccess, messageRefs);
      const completion = yield* Deferred.make<SubagentResult, SubagentError>();
      const message = withMessageReferences(
        withInputReferences(normalized, inputReferences),
        messageReferences,
      );
      const input: RuntimeRecoveryInput = {
        turnId: userInput?.turnId ?? crypto.randomUUID(),
        text:
          author === "assistant"
            ? yield* delegatedMessage(
                message,
                parentSessionId,
                handle.recovery.parentProfile,
                handle.recovery.parentWorkingDirectory,
                handle.recovery.parentSessionDirectory,
              )
            : message,
        delivery,
        attachments: [],
        markdown: userInput?.markdown ?? false,
      };
      // Grants and provenance preparation can yield while the worker settles. Claim
      // against the current accepted set, not the status from before those effects.
      while (true) {
        const admission = yield* SubscriptionRef.modify(
          coordinator.state,
          (state): readonly [InputAdmission, SubagentCoordinatorState] => {
            const current = state.handles.get(handle.handleId);
            if (
              !current ||
              current.parentSessionId !== parentSessionId ||
              workerResolutionFenced(state, parentSessionId)
            )
              return [{ kind: "closed" } as const, state] as const;
            const active = current.status === "queued" || current.status === "running";
            if (active && delivery === "prompt" && !userInput)
              return [{ kind: "busy" } as const, state] as const;
            if (hasRetainableReport(current)) return [{ kind: "report", handle: current }, state];
            // The drained observer owns finalization. Appending now would let
            // completeHandle erase the newly accepted input.
            if (
              (active && current.recovery.pendingInputs.length === 0) ||
              (current.status === "aborted" && !workerTurnSettled(current)) ||
              current.completionDisposition === "notifying"
            )
              return [{ kind: "draining" } as const, state] as const;
            // It was canceled or failed before its first turn, which has to come first now.
            const task = active ? undefined : current.recovery.unstartedTask;
            const accepted = {
              ...input,
              delivery:
                userInput || !canQueue || task
                  ? active || task
                    ? ("follow-up" as const)
                    : ("prompt" as const)
                  : delivery,
            };
            return [
              { kind: "accepted", handle: current, active, input: accepted } as const,
              updateHandle(state, handle.handleId, (value) => ({
                ...value,
                status: active ? value.status : "queued",
                dispatching: value.status === "running" && value.runtimeHandle !== undefined,
                error: active ? value.error : undefined,
                failurePhase: active ? value.failurePhase : undefined,
                result: active ? value.result : undefined,
                completion: active ? value.completion : completion,
                inputReferences: [
                  ...new Map(
                    [...value.inputReferences, ...inputReferences].map((ref) => [ref.id, ref]),
                  ).values(),
                ],
                messageReferences: [...new Set([...value.messageReferences, ...messageReferences])],
                recovery: {
                  ...(active
                    ? withInput(value.recovery, accepted)
                    : {
                        ...value.recovery,
                        completionId: crypto.randomUUID(),
                        pendingInputs: task ? [task, accepted] : [accepted],
                        runInputIds: [...(task ? [task.turnId] : []), accepted.turnId],
                      }),
                  notifyOnCompletion:
                    background && !userInput ? true : value.recovery.notifyOnCompletion,
                  continuation: continuation ?? value.recovery.continuation ?? "none",
                },
                completionDisposition: active
                  ? value.completionDisposition
                  : background && !userInput
                    ? "pending"
                    : "waited",
                activityRevision: value.activityRevision + 1,
              })),
            ] as const;
          },
        );
        if (admission.kind === "report") {
          yield* settleCompletionForFollowUp(admission.handle);
          yield* requireHandle(parentSessionId, rawHandleId);
          continue;
        }
        if (admission.kind === "draining") {
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter((state) => {
              const current = state.handles.get(handle.handleId);
              return (
                !current ||
                hasRetainableReport(current) ||
                (current.status !== "queued" &&
                  current.status !== "running" &&
                  (current.status !== "aborted" || workerTurnSettled(current)) &&
                  current.completionDisposition !== "notifying")
              );
            }),
            Stream.runHead,
          );
          yield* requireHandle(parentSessionId, rawHandleId);
          continue;
        }
        if (admission.kind !== "accepted")
          return yield* new SubagentError({
            operation: delivery,
            message:
              admission.kind === "busy"
                ? "That subagent already has active work; use subagents.follow-up to queue an update"
                : "That subagent is no longer available for input",
          });
        const runtime =
          admission.active && admission.handle.status === "running"
            ? admission.handle.runtimeHandle
            : undefined;
        yield* checkpoint(handle.handleId).pipe(
          Effect.andThen(
            runtime?.submit(admission.input).pipe(
              asError(delivery),
              Effect.tapError(() => rollbackInput(handle.handleId, input.turnId)),
            ) ?? Effect.void,
          ),
          Effect.ensuring(
            runtime
              ? mutateHandle(handle.handleId, (current) => ({ ...current, dispatching: false }))
              : Effect.void,
          ),
        );
        return { handle: admission.handle, active: admission.active };
      }
    }),
  );
  const receipt = () =>
    jsonValue({
      continuation: continuation ?? handle.recovery.continuation ?? "none",
      handleId: handle.handleId,
      task: handle.task,
      projectPath: handle.projectPath,
      status: active ? handle.status : "queued",
      fastMode: handle.fastMode,
      resolvedModel: handle.resolvedModel,
    });
  if (active) return receipt();
  const slot = yield* RcMap.get(coordinator.slots, handle.workingDirectory).pipe(
    Effect.provideService(Scope.Scope, handle.scope),
  );
  const execute = slot
    .withPermit(
      handle.recovery.unstartedTask
        ? executeFirstTurn(handle.handleId)
        : observeTurn(handle.handleId, delivery),
    )
    .pipe(
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          if (yield* Ref.get(coordinator.shuttingDown)) return;
          if (handle.runtimeHandle) yield* handle.runtimeHandle.abort().pipe(Effect.ignore);
        }),
      ),
    );
  if (background) {
    yield* FiberMap.run(
      coordinator.fibers,
      handle.handleId,
      execute.pipe(
        Effect.matchCauseEffect({
          onSuccess: (result) => completeHandle(handle.handleId, result),
          onFailure: (cause) => failHandle(handle.handleId, cause),
        }),
      ),
    );
    return receipt();
  }
  const result = yield* execute.pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? completeHandle(handle.handleId, exit.value)
        : Ref.get(coordinator.shuttingDown).pipe(
            Effect.flatMap((stopping) =>
              stopping ? Effect.void : failHandle(handle.handleId, exit.cause),
            ),
          ),
    ),
  );
  return jsonValue(parentResult(handle, result));
});

export const readAttachment = Effect.fn("Subagents.readAttachment")(function* (
  input: AttachmentReadInput & { parentSessionId: string; handleId: string },
) {
  const handleId = yield* Schema.decodeUnknownEffect(SubagentHandleId)(input.handleId).pipe(
    asError("readAttachment"),
  );
  const coordinator = yield* SubagentCoordinator;
  const live = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
  const saved = yield* coordinator.storage.history.get(handleId);
  const owner = live
    ? { parentSessionId: live.parentSessionId, privateSessionId: live.recovery.privateSessionId }
    : saved;
  if (!owner || owner.parentSessionId !== input.parentSessionId)
    return yield* new SubagentError({
      operation: "readAttachment",
      message: "That subagent handle does not belong to this parent session",
    });
  const storage = yield* TaskInputStorage;
  return yield* storage
    .readForDisplay(owner.privateSessionId, input)
    .pipe(asError("readAttachment"));
});

/** Human and agent follow-ups share queue-first admission, retaining their own provenance. */
export const submitUserInput = Effect.fn("Subagents.submitUserInput")(function* (input: {
  parentSessionId: string;
  handleId: string;
  text: string;
  renderUserMessageAsMarkdown: boolean;
}) {
  const turnId = crypto.randomUUID();
  yield* prompt(
    input.parentSessionId,
    input.handleId,
    input.text,
    "follow-up",
    true,
    undefined,
    undefined,
    undefined,
    "user",
    { turnId, markdown: input.renderUserMessageAsMarkdown },
  );
  return { turnId };
});

export const editQueuedUserInput = Effect.fn("Subagents.editQueuedUserInput")(function* (input: {
  parentSessionId: string;
  handleId: string;
  partId: string;
  operation: "remove" | "steer" | "send-now" | "reorder" | "update";
  text?: string;
  itemId?: string;
  position?: number;
  confirmSharedRun?: string;
}) {
  if (input.operation === "update" && input.text === undefined)
    return yield* new SubagentError({
      operation: input.operation,
      message: "Message text is required",
    });
  const handle = yield* requireHandle(input.parentSessionId, input.handleId);
  if (handle.status === "queued") {
    const pending = handle.recovery.pendingInputs
      .slice(1)
      .find((entry) => queuedWorkerInputId(entry.turnId) === input.partId);
    const editable =
      input.operation === "remove" ||
      (input.operation === "update" && pending && !parseCrossSessionMessage(pending.text));
    if (!pending || !editable)
      return yield* new SubagentError({
        operation: input.operation,
        message:
          "Before the worker starts, a queued follow-up can only be canceled, or edited if the user wrote it",
      });
    const coordinator = yield* SubagentCoordinator;
    const removed = yield* SubscriptionRef.modify(coordinator.state, (state) => {
      if (
        workerResolutionFenced(state, handle.parentSessionId) ||
        state.handles.get(handle.handleId)?.status !== "queued"
      )
        return [false, state] as const;
      return [
        true,
        updateHandle(state, handle.handleId, (current) => ({
          ...current,
          activityRevision: current.activityRevision + 1,
          recovery:
            input.operation === "update"
              ? {
                  ...current.recovery,
                  pendingInputs: current.recovery.pendingInputs.map((entry) =>
                    entry.turnId === pending.turnId
                      ? { ...entry, text: input.text ?? entry.text }
                      : entry,
                  ),
                }
              : withoutInput(current.recovery, pending.turnId),
        })),
      ] as const;
    });
    if (!removed)
      return yield* new SubagentError({
        operation: input.operation,
        message: "The worker has started; retry canceling its queued follow-up",
      });
    yield* checkpoint(handle.handleId);
    return;
  }
  const runtime = handle.runtimeHandle;
  if (!runtime)
    return yield* new SubagentError({
      operation: input.operation,
      message: "The subagent is unavailable",
    });
  const snapshot = yield* runtime.snapshot().pipe(asError(input.operation));
  const part = snapshot.parts.find((part) => part.id === input.partId);
  if (
    part?.kind !== "text" ||
    part.role !== "user" ||
    !part.queuedInput ||
    part.crossSession ||
    part.scheduled
  )
    return yield* new SubagentError({
      operation: input.operation,
      message: "That queued input is unavailable",
    });
  if (input.operation === "remove") {
    yield* runtime.removeQueuedMessage(input.partId).pipe(asError(input.operation));
    yield* mutateHandle(handle.handleId, (current) => ({
      ...current,
      recovery: withoutInput(current.recovery, part.queuedInput?.turnId),
    }));
  } else if (input.operation === "update") {
    yield* runtime
      .updateQueuedMessage(input.partId, input.text ?? "")
      .pipe(asError(input.operation));
    yield* mutateHandle(handle.handleId, (current) => ({
      ...current,
      recovery: {
        ...current.recovery,
        pendingInputs: current.recovery.pendingInputs.map((item) =>
          item.turnId === part.queuedInput?.turnId
            ? { ...item, text: input.text ?? item.text }
            : item,
        ),
      },
    }));
  } else if (input.operation === "steer") {
    yield* runtime.steerQueuedMessage(input.partId).pipe(asError(input.operation));
    yield* mutateHandle(handle.handleId, (current) => ({
      ...current,
      recovery: {
        ...current.recovery,
        pendingInputs: current.recovery.pendingInputs.map((item) =>
          item.turnId === part.queuedInput?.turnId ? { ...item, delivery: "steer" } : item,
        ),
      },
    }));
  } else if (input.operation === "send-now")
    yield* runtime
      .sendQueuedMessageNow(input.partId, input.confirmSharedRun)
      .pipe(asError(input.operation));
  else {
    if (!input.itemId || input.position === undefined || input.itemId !== part.queuedInput.itemId)
      return yield* new SubagentError({
        operation: input.operation,
        message: "Queue item and position are required",
      });
    yield* runtime
      .reorderPendingMessage({ itemId: input.itemId, position: input.position })
      .pipe(asError(input.operation));
    const pending = yield* runtime.pendingMessages().pipe(asError(input.operation));
    const turnIds = pending.items.flatMap((item) => {
      const queued = snapshot.parts.find(
        (part) => part.kind === "text" && part.queuedInput?.itemId === item.itemId,
      );
      return queued?.kind === "text" && queued.queuedInput?.turnId
        ? [queued.queuedInput.turnId]
        : [];
    });
    yield* mutateHandle(handle.handleId, (current) => ({
      ...current,
      recovery: {
        ...current.recovery,
        pendingInputs: [
          ...current.recovery.pendingInputs.filter((item) => !turnIds.includes(item.turnId)),
          ...turnIds.flatMap((id) =>
            current.recovery.pendingInputs.filter((item) => item.turnId === id),
          ),
        ],
      },
    }));
  }
  const updated = yield* runtime.snapshot().pipe(asError(input.operation));
  yield* mutateHandle(handle.handleId, (current) => ({
    ...current,
    parts: projectParts(updated.parts),
  }));
  yield* checkpoint(handle.handleId);
});

export const setUserMessageMarkdown = Effect.fn("Subagents.setUserMessageMarkdown")(
  function* (input: {
    parentSessionId: string;
    handleId: string;
    entryId: string;
    renderAsMarkdown: boolean;
  }) {
    const handle = yield* requireHandle(input.parentSessionId, input.handleId);
    if (!handle.runtimeHandle)
      return yield* new SubagentError({
        operation: "setUserMessageMarkdown",
        message: "The subagent is unavailable",
      });
    yield* handle.runtimeHandle
      .setUserMessageMarkdown(input.entryId, input.renderAsMarkdown)
      .pipe(asError("setUserMessageMarkdown"));
    const snapshot = yield* handle.runtimeHandle.snapshot().pipe(asError("setUserMessageMarkdown"));
    yield* mutateHandle(handle.handleId, (current) => ({
      ...current,
      parts: projectParts(snapshot.parts),
    }));
  },
);

export const steer = Effect.fn("Subagents.steer")(function* (
  parentSessionId: string,
  rawHandleId: string,
  text: string,
) {
  const handle = yield* requireHandle(parentSessionId, rawHandleId);
  if (handle.status !== "running" || !handle.runtimeHandle)
    return yield* new SubagentError({
      operation: "steer",
      message: "That subagent is no longer available to steer",
    });
  const normalized = text.trim();
  if (!normalized)
    return yield* new SubagentError({ operation: "steer", message: "Steer text is required" });
  const input: RuntimeRecoveryInput = {
    turnId: crypto.randomUUID(),
    text: normalized,
    delivery: "steer",
    attachments: [],
    markdown: false,
  };
  yield* mutateHandle(handle.handleId, (current) => ({
    ...current,
    recovery: withInput(current.recovery, input),
  }));
  yield* checkpoint(handle.handleId);
  yield* handle.runtimeHandle.submit(input).pipe(
    asError("steer"),
    Effect.tapError(() => rollbackInput(handle.handleId, input.turnId)),
  );
});
