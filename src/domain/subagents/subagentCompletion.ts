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
import type { ConversationSnapshot } from "../../contracts/conversations/session-contract";
import * as projectTodoAttention from "../projects/projectTodoAttention";
import * as projectTodoUpdates from "../projects/projectTodoUpdates";
import {
  boundedReportText,
  SUBAGENT_REPORT_UNREFERENCED_LIMIT,
  subagentFinalAnswerPart,
  subagentReportRef,
} from "../../contracts/subagents/subagent-report";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type { SubagentHandleId } from "../../contracts/subagents/subagent-data";
import { SubagentError, type SubagentResult } from "../../contracts/subagents/subagent-data";
import {
  SubagentCoordinator,
  updateHandle,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import { asSubagentError as asError } from "./subagent-error-message";
import { checkpoint, mutateHandle, requireHandleById } from "./subagentHandleState";

export const jsonValue = <A>(value: A): Schema.Schema.Type<typeof Schema.Json> =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(value)));
export const projectParts = (parts: ConversationSnapshot["parts"]) =>
  parts.slice(-10_000).map(jsonValue);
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

type ParentHandle = Pick<SubagentHandleState, "parentSessionId"> & {
  readonly recovery: Pick<SubagentHandleState["recovery"], "parentProfile">;
};

/** Parent-facing projection: Cake Chat keeps only the final answer (never child tool activity),
 * and every parent receives the exact ref to that answer's full text in the worker's native session. */
const parentProjection = (
  handle: ParentHandle,
  result: SubagentResult,
  answerLimit: number | undefined,
): SubagentResult => {
  const reportRef = subagentReportRef(handle.parentSessionId, result);
  const referenced = reportRef ? { ...result, reportRef } : result;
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
            text:
              answerLimit === undefined
                ? answer.text
                : boundedReportText(answer.text, answerLimit, reportRef),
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

export const snapshotResult = (
  handle: SubagentHandleState,
  snapshot: ConversationSnapshot,
  status: SubagentResult["status"],
  error?: string,
): SubagentResult => {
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
  return result;
};

export const completeHandle = Effect.fn("Subagents.completeHandle")(function* (
  handleId: SubagentHandleId,
  result: SubagentResult,
) {
  const coordinator = yield* SubagentCoordinator;
  const shouldNotify = yield* SubscriptionRef.modify(coordinator.state, (state) => {
    const current = state.handles.get(handleId);
    if (!current || current.result) return [false, state] as const;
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
    return [notify, updateHandle(state, handleId, () => next)] as const;
  });
  const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
  if (!handle) return;
  yield* checkpoint(handleId);
  yield* Deferred.succeed(handle.completion, result);
  // A failed worker's last text is mid-task narration; its error is the report.
  const report =
    result.status === "error"
      ? result.error || subagentFinalAnswerPart(result)?.text
      : subagentFinalAnswerPart(result)?.text;
  if (result.status !== "aborted" && report)
    yield* projectTodoUpdates.offer({
      sessionId: handle.parentSessionId,
      ...(handle.projectPath ? { projectPath: handle.projectPath } : null),
      subagent: { parentSessionId: handle.parentSessionId, handleId },
      text: result.status === "complete" ? report : `Worker ${result.status}: ${report}`,
    });
  if (shouldNotify) yield* deliverCompletion(handleId);
});

// Serialize the handoff, not the wait for an idle recipient. Human Resolve uses
// the same lease without waiting, so it can retire stranded delivery safely.
const commitCompletion = Effect.fn("Subagents.commitCompletion")(function* <E, R>(
  handle: SubagentHandleState,
  deliver: Effect.Effect<void, E, R>,
) {
  const coordinator = yield* SubagentCoordinator;
  const storage = yield* SessionFamilyStorage;
  const {
    handleId,
    parentSessionId,
    recovery: { completionId },
  } = handle;
  const owed = (current: SubagentHandleState | undefined) =>
    current?.completionDisposition === "notifying" &&
    current.recovery.completionId === completionId;
  yield* storage
    .withNoticeDelivery(
      parentSessionId,
      "subagent.completion",
      Effect.gen(function* () {
        const current = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
        // Release may have committed while this delivery waited for the recipient.
        // History also wins if removing the old recovery record failed.
        if (!owed(current) || (yield* coordinator.storage.history.get(handleId))) return;
        yield* deliver;
        yield* mutateHandle(handleId, (current) =>
          owed(current) ? { ...current, completionDisposition: "notified" } : current,
        );
        yield* checkpoint(handleId);
      }),
    )
    .pipe(asError("completion"));
});

export const deliverCompletion = Effect.fn("Subagents.deliverCompletion")(function* (
  handleId: SubagentHandleId,
) {
  const handle = yield* requireHandleById(handleId);
  if (!handle.result || handle.completionDisposition !== "notifying") return;
  const result = handle.result;
  const original = subagentFinalAnswerPart(result);
  const answer = original?.text;
  if (handle.recovery.continuation === "none") {
    const storage = yield* SessionFamilyStorage;
    yield* commitCompletion(
      handle,
      Effect.gen(function* () {
        const report = {
          id: handle.recovery.completionId,
          recipientSessionId: handle.parentSessionId,
          source: {
            kind: "subagent" as const,
            handleId: handle.handleId,
            sessionId: handle.recovery.privateSessionId,
            task: handle.task,
            status: result.status,
            ...(original ? { messageId: original.entryId ?? original.id } : null),
          },
          text:
            result.status === "complete"
              ? answer || "Subagent completed without a final report."
              : `Subagent ${result.status}: ${result.error || answer || "No final report was produced."}`,
        };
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
    yield* commitCompletion(
      handle,
      receipt
        ? Effect.void
        : parent.notifySubagentCompletion(completionResult(handle, result), completionId),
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
  if (!aborted && !handle.runtimeHandle) Object.assign(result, { failurePhase: "start" });
  yield* completeHandle(handleId, result);
});
