import {
  Cause,
  Deferred,
  Effect,
  Option,
  Ref,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { CakeChatComposerPresence } from "../../services/session-catalogs/CakeChatComposerPresence";
import { supportsDelivery } from "../session-families/automaticDelivery";
import {
  uiPartSchema,
  type ConversationSnapshot,
} from "../../contracts/conversations/session-contract";
import type { PendingReport } from "../../contracts/conversations/pending-report";
import * as projectTodoAttention from "../projects/projectTodoAttention";
import * as projectTodoUpdates from "../projects/projectTodoUpdates";
import {
  boundedReportText,
  SUBAGENT_REPORT_UNREFERENCED_LIMIT,
  pendingSubagentReport,
  subagentCompletionMessage,
  subagentFinalAnswerPart,
  withAnswerRefs,
} from "../../contracts/subagents/subagent-report";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import type { SubagentHandleId } from "../../contracts/subagents/subagent-data";
import { SubagentError, type SubagentResult } from "../../contracts/subagents/subagent-data";
import {
  SubagentCoordinator,
  updateHandle,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import { asSubagentError as asError } from "./subagent-error-message";
import {
  checkpoint,
  mutateHandle,
  requireHandleById,
  workerTurnSettled,
} from "./subagentHandleState";
import { readEarlierAnswers } from "./subagentAnswers";

export const jsonValue = <A>(value: A): Schema.Schema.Type<typeof Schema.Json> =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(value)));
/** What the worker itself did. A fork's transcript begins with a copy of its parent's. */
export const projectParts = (parts: ConversationSnapshot["parts"]) =>
  parts
    .filter((part) => !part.originalHistory)
    .slice(-10_000)
    .map(jsonValue);
export const projectedPartId = (part: Schema.Schema.Type<typeof Schema.Json>) => {
  const decoded = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }))(part);
  return Option.isSome(decoded) ? decoded.value.id : undefined;
};
const preserveAbortedParts = (
  existing: ReadonlyArray<Schema.Schema.Type<typeof Schema.Json>>,
  final: ReadonlyArray<Schema.Schema.Type<typeof Schema.Json>>,
) => {
  const merged = [...existing];
  const indexes = new Map(
    merged.flatMap((part, index) => {
      const id = projectedPartId(part);
      return id === undefined ? [] : [[id, index] as const];
    }),
  );
  for (const part of final) {
    const id = projectedPartId(part);
    const index = id === undefined ? undefined : indexes.get(id);
    if (index === undefined) {
      if (id !== undefined) indexes.set(id, merged.length);
      merged.push(part);
    } else merged[index] = part;
  }
  return merged.slice(-10_000);
};

/** Failure text fits the persisted schema; a cut is stated explicitly, never a silent tail drop. */
export const boundedError = (message: string) =>
  message.length <= 16_384
    ? message
    : boundedReportText(message, SUBAGENT_REPORT_UNREFERENCED_LIMIT);

const decodePart = Schema.decodeUnknownOption(uiPartSchema);

type ParentHandle = Pick<SubagentHandleState, "parentSessionId"> & {
  readonly recovery: Pick<SubagentHandleState["recovery"], "parentProfile">;
};

/** Parent-facing projection: Cake Chat keeps only final answers (never child tool activity), and
 * every parent receives the exact ref to each answer's full text in the worker's native session. */
const parentProjection = (
  handle: ParentHandle,
  result: SubagentResult,
  answerLimit: number | undefined,
): SubagentResult => {
  const linked = withAnswerRefs(handle.parentSessionId, result.handleId, result);
  const { reportRef } = linked;
  const bounded = (text: string, ref?: string) =>
    answerLimit === undefined ? text : boundedReportText(text, answerLimit, ref);
  const referenced: SubagentResult = {
    ...linked,
    ...(linked.earlierAnswers
      ? {
          earlierAnswers: linked.earlierAnswers.map((answer) => ({
            ...answer,
            text: bounded(answer.text, answer.reportRef),
          })),
        }
      : null),
  };
  if (handle.recovery.parentProfile !== "CakeChatSession") return referenced;
  if (result.status !== "complete") return { ...referenced, parts: [] };
  const answer = subagentFinalAnswerPart(result);
  return {
    ...referenced,
    parts: answer
      ? [
          {
            id: answer.id,
            ...(answer.entryId ? { entryId: answer.entryId } : null),
            kind: "text",
            role: "assistant",
            status: answer.status,
            text: bounded(answer.text, reportRef),
          },
        ]
      : [],
  };
};

/** Tool results (wait/run) cross into durable history: long answers are cut with an explicit marker. */
export const parentResult = (handle: ParentHandle, result: SubagentResult) =>
  parentProjection(handle, result, SUBAGENT_REPORT_UNREFERENCED_LIMIT);

/** The completion formatter bounds the answer itself, so it needs the untruncated total. */
export const completionResult = (handle: ParentHandle, result: SubagentResult) =>
  parentProjection(handle, result, undefined);

export const snapshotResult = Effect.fn("Subagents.snapshotResult")(function* (
  handle: SubagentHandleState,
  snapshot: Pick<ConversationSnapshot, "streaming" | "parts" | "usage" | "historyCursor">,
  status: SubagentResult["status"],
  error?: string,
) {
  const earlierAnswers = yield* readEarlierAnswers(
    handle.recovery,
    status,
    snapshot,
    handle.runtimeHandle,
  );
  const finalParts = projectParts(snapshot.parts);
  const result: SubagentResult = {
    handleId: handle.handleId,
    task: handle.task,
    status,
    resolvedModel: handle.resolvedModel,
    fastMode: handle.fastMode,
    streaming: snapshot.streaming,
    parts: status === "aborted" ? preserveAbortedParts(handle.parts, finalParts) : finalParts,
  };
  if (handle.projectPath) Object.assign(result, { projectPath: handle.projectPath });
  if (snapshot.usage !== undefined) Object.assign(result, { usage: jsonValue(snapshot.usage) });
  if (error !== undefined) Object.assign(result, { error: boundedError(error) });
  if (earlierAnswers.length) Object.assign(result, { earlierAnswers });
  return result;
});

export const completeHandle = Effect.fn("Subagents.completeHandle")(function* (
  handleId: SubagentHandleId,
  result: SubagentResult,
) {
  const coordinator = yield* SubagentCoordinator;
  const completed = yield* SubscriptionRef.modify(coordinator.state, (state) => {
    const current = state.handles.get(handleId);
    if (!current || current.result) return [undefined, state] as const;
    const notify =
      current.recovery.notifyOnCompletion &&
      current.waiters === 0 &&
      (current.completionDisposition === "pending" ||
        current.completionDisposition === "notifying");
    const next: SubagentHandleState = {
      ...current,
      status: result.status,
      streaming: result.streaming,
      parts: result.parts,
      usage: result.usage,
      error: result.error,
      failurePhase: result.failurePhase,
      result,
      recovery: { ...current.recovery, pendingInputs: [] },
      completionDisposition:
        current.completionDisposition === "notified" ? "notified" : notify ? "notifying" : "waited",
      activityRevision: current.activityRevision + 1,
    };
    return [{ notify, handle: next }, updateHandle(state, handleId, () => next)] as const;
  });
  if (!completed) return;
  const { handle, notify } = completed;
  yield* checkpoint(handleId);
  yield* Deferred.succeed(handle.completion, result);
  // A failed worker's last text is mid-task narration; its error is the report.
  const answer = subagentFinalAnswerPart(result);
  const error = result.status === "error" ? result.error : undefined;
  const report = error || answer?.text;
  const updates: { text: string; entryId?: string | undefined }[] = [
    ...(result.earlierAnswers ?? []),
  ];
  if (result.status !== "aborted" && report)
    updates.push({
      text: result.status === "complete" ? report : `Worker ${result.status}: ${report}`,
      entryId: error ? undefined : answer?.entryId,
    });
  for (const { text, entryId } of updates)
    yield* projectTodoUpdates.offer({
      sessionId: handle.parentSessionId,
      ...(handle.projectPath ? { projectPath: handle.projectPath } : null),
      subagent: { parentSessionId: handle.parentSessionId, handleId },
      ...(entryId ? { entryId } : null),
      text,
    });
  if (notify) yield* deliverCompletion(handleId, handle.recovery.completionId);
});

export const completionReport = (
  record: Pick<
    SubagentRecord,
    "completionId" | "parentSessionId" | "handleId" | "privateSessionId" | "task"
  >,
  result: Pick<SubagentResult, "status" | "parts" | "error" | "earlierAnswers">,
): PendingReport => {
  const original = subagentFinalAnswerPart(result) ?? result.earlierAnswers?.at(-1);
  return {
    id: record.completionId,
    recipientSessionId: record.parentSessionId,
    source: {
      kind: "subagent",
      handleId: record.handleId,
      sessionId: record.privateSessionId,
      task: record.task,
      status: result.status,
      ...(original ? { messageId: original.entryId ?? original.id } : null),
      ...(result.earlierAnswers?.length ? { several: true } : null),
    },
    text: pendingSubagentReport(withAnswerRefs(record.parentSessionId, record.handleId, result)),
  };
};

export const hasQuietReport = Effect.fn("Subagents.hasQuietReport")(function* (
  record: Pick<SubagentRecord, "completionId" | "parentSessionId">,
) {
  const state = yield* (yield* SessionFamilyStorage).state();
  const matches = (item: { id: string; recipientSessionId: string }) =>
    item.id === record.completionId && item.recipientSessionId === record.parentSessionId;
  return Boolean(state.deferredReferences?.some(matches) || state.handledReports?.some(matches));
});

// Under the recipient's delivery lease, recheck ownership after any idle wait
// and write the checkpoint only after native admission or durable quiet reporting.
const commitCompletion = Effect.fn("Subagents.commitCompletion")(function* <E, R>(
  handle: SubagentHandleState,
  deliver: Effect.Effect<void, E, R>,
) {
  const coordinator = yield* SubagentCoordinator;
  const {
    handleId,
    recovery: { completionId },
  } = handle;
  const current = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
  if (
    current?.completionDisposition !== "notifying" ||
    current.recovery.completionId !== completionId ||
    (yield* coordinator.storage.history.get(handleId))
  )
    return;
  yield* deliver;
  yield* checkpoint(handleId, completionId);
});

/** A follow-up can replace the completion ID. Retain the previous outcome first,
 * without replaying its automatic continuation, even if the parent has since resumed. */
export const settleCompletionForFollowUp = Effect.fn("Subagents.settleCompletionForFollowUp")(
  function* (handle: SubagentHandleState) {
    const result = handle.result;
    if (!result || !workerTurnSettled(handle) || handle.parentRuntime?.profile !== "ProjectSession")
      return yield* new SubagentError({
        operation: "follow-up",
        message: "The previous worker turn is still settling",
      });
    const storage = yield* SessionFamilyStorage;
    yield* storage
      .withNoticeDeliveryDeadline(
        handle.parentSessionId,
        "subagent.follow-up",
        commitCompletion(
          handle,
          Effect.gen(function* () {
            if (yield* hasQuietReport(handle.recovery)) return;
            if (handle.recovery.continuation !== "none") {
              const receipt = handle.parentRuntime?.inputReceipt?.(handle.recovery.completionId);
              if (receipt && (yield* receipt)) return;
            }
            yield* storage.deferReferenceNotice(completionReport(handle.recovery, result));
          }),
        ),
      )
      .pipe(asError("follow-up"));
  },
);

/** A fast worker can finish before its parent reaches wait. Under the delivery
 * lease, claim that result or retract only its still-queued, unedited continuation. */
export const claimWaitedCompletion = Effect.fn("Subagents.claimWaitedCompletion")(function* (
  handle: SubagentHandleState,
  result: SubagentResult,
) {
  const {
    handleId,
    parentRuntime: parent,
    recovery: { completionId, continuation },
  } = handle;
  if (
    !parent ||
    !handle.recovery.notifyOnCompletion ||
    continuation !== "resume" ||
    handle.completionDisposition === "waited"
  )
    return;
  const storage = yield* SessionFamilyStorage;
  const coordinator = yield* SubagentCoordinator;
  yield* storage
    .withNoticeDelivery(
      handle.parentSessionId,
      "subagent.wait",
      Effect.gen(function* () {
        const current = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
        if (
          current?.recovery.completionId === completionId &&
          current.completionDisposition === "notifying"
        ) {
          yield* mutateHandle(handleId, (value) => ({ ...value, completionDisposition: "waited" }));
          yield* checkpoint(handleId);
          return;
        }
        const queue = yield* parent.pendingMessages(true);
        const item = queue.items.find(
          (row) =>
            (row.inputId ?? row.turnId) === completionId &&
            row.lane === "follow-up" &&
            row.state === "queued",
        );
        if (
          item?.partId &&
          item.text === subagentCompletionMessage(completionResult(handle, result))
        )
          yield* parent.removeQueuedMessage(item.partId);
      }),
    )
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not retire a subagent continuation after wait", error.message),
      ),
    );
});

export const deliverCompletion = Effect.fn("Subagents.deliverCompletion")(function* (
  handleId: SubagentHandleId,
  expectedCompletionId?: string,
) {
  const handle = yield* requireHandleById(handleId);
  if (
    !handle.result ||
    handle.completionDisposition !== "notifying" ||
    (expectedCompletionId !== undefined && handle.recovery.completionId !== expectedCompletionId)
  )
    return;
  const result = handle.result;
  const storage = yield* SessionFamilyStorage;
  const commit = <E, R>(deliver: Effect.Effect<void, E, R>) =>
    storage
      .withNoticeDelivery(
        handle.parentSessionId,
        "subagent.completion",
        commitCompletion(handle, deliver),
      )
      .pipe(asError("completion"));
  if (handle.recovery.continuation === "none") {
    yield* commit(
      Effect.gen(function* () {
        const report = completionReport(handle.recovery, result);
        if (
          !(yield* projectTodoAttention.hold(report, {
            sessionId: handle.parentSessionId,
            subagent: { parentSessionId: handle.parentSessionId, handleId: handle.handleId },
          }))
        )
          yield* storage.deferReferenceNotice(report);
      }),
    );
  } else {
    const projectParent = handle.parentRuntime?.profile === "ProjectSession";
    if (projectParent && (yield* hasQuietReport(handle.recovery).pipe(asError("completion")))) {
      yield* commit(Effect.void);
      return;
    }
    const parent = handle.parentRuntime;
    if (!parent)
      return yield* new SubagentError({
        operation: "completion",
        message: "Parent unavailable for worker handoff",
      });
    const completionId = handle.recovery.completionId;
    const receipt = parent.inputReceipt
      ? yield* parent.inputReceipt(completionId).pipe(asError("completion"))
      : undefined;
    if (!receipt) {
      const snapshot = yield* parent.snapshot().pipe(asError("completion"));
      if (!supportsDelivery(snapshot, "queue")) {
        // A settled event need not be followed by a final idle snapshot. Re-read
        // native activity at each boundary; only the settling ID may still be
        // present until the bridge finishes publishing its settlement.
        const presence = yield* Effect.serviceOption(CakeChatComposerPresence);
        const idle = yield* parent.updates.pipe(
          Stream.filter(
            (update) =>
              update._tag === "Snapshot" ||
              update.event.type === "snapshot-updated" ||
              update.event.type === "streaming" ||
              update.event.type === "turn-settled",
          ),
          Stream.filterEffect((update) =>
            Effect.gen(function* () {
              if (Option.isSome(presence))
                yield* presence.value
                  .holdsInterrupts(handle.parentSessionId)
                  .pipe(
                    Effect.repeat({ schedule: Schedule.spaced("1 second"), while: (held) => held }),
                  );
              const settled =
                update._tag === "Event" && update.event.type === "turn-settled"
                  ? update.event.turnId
                  : undefined;
              const state = yield* parent.snapshot();
              return (
                !state.streaming &&
                !state.queuePaused &&
                !(yield* parent.pendingMessages()).items.length &&
                !(yield* parent.currentTurnIds()).some((id) => id !== settled)
              );
            }),
          ),
          Stream.runHead,
          asError("completion"),
        );
        if (Option.isNone(idle)) return;
      }
    }
    yield* commit(
      Effect.gen(function* () {
        if (receipt) return;
        // A crash before the checkpoint or a racing follow-up can leave the quiet
        // report as the only receipt. Never replace it with a continuation.
        if (projectParent && (yield* hasQuietReport(handle.recovery))) return;
        yield* parent.notifySubagentCompletion(completionResult(handle, result), completionId).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (error.reason !== "stopped-subagent-parent") return yield* error;
              yield* storage.deferReferenceNotice(completionReport(handle.recovery, result));
            }),
          ),
        );
      }),
    );
  }
});

export const failHandle = Effect.fn("Subagents.failHandle")(function* (
  handleId: SubagentHandleId,
  cause: Cause.Cause<unknown>,
) {
  const coordinator = yield* SubagentCoordinator;
  if (yield* Ref.get(coordinator.shuttingDown)) return;
  const handle = yield* requireHandleById(handleId).pipe(
    Effect.catchTag("SubagentError", () => Effect.succeed(undefined)),
  );
  if (!handle || handle.result) return;
  const aborted = Cause.hasInterrupts(cause) || handle.status === "aborted";
  const failure = Cause.findErrorOption(cause);
  const message =
    Option.isSome(failure) && failure.value instanceof SubagentError
      ? failure.value.message
      : Cause.pretty(cause);
  const result: SubagentResult = {
    handleId: handle.handleId,
    task: handle.task,
    status: aborted ? "aborted" : "error",
    resolvedModel: handle.resolvedModel,
    fastMode: handle.fastMode,
    streaming: false,
    parts: handle.parts,
    error: boundedError(aborted ? "Subagent aborted" : message),
  };
  if (handle.projectPath) Object.assign(result, { projectPath: handle.projectPath });
  if (!aborted && !handle.runtimeHandle && !handle.recovery.lookup)
    Object.assign(result, { failurePhase: "start" });
  // Turns that finished before the failure keep their answers.
  const earlierAnswers = yield* readEarlierAnswers(handle.recovery, result.status, {
    parts: handle.parts.flatMap((part) => Option.toArray(decodePart(part))),
  });
  if (earlierAnswers.length) Object.assign(result, { earlierAnswers });
  yield* completeHandle(handleId, result);
});
