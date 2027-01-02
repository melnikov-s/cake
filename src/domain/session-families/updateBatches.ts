import { DateTime, Effect, Option } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isPermanentChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  addReferenceNotifications,
  pendingReportPage,
  pendingReportPresentation,
} from "../../contracts/conversations/reference-notification";
import { updateBatchDueAt, updateBatchReminder } from "../../contracts/conversations/update-batch";
import type { SessionContextMetadata } from "../../contracts/conversations/session-context-metadata";
import { sessionContextCost } from "../../utils/session-context-cost";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { supportsDelivery } from "./automaticDelivery";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { CakeChatComposerPresence } from "../../services/session-catalogs/CakeChatComposerPresence";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  isOwedResult,
  type SessionFamilyDocument,
  type UpdateBatch,
} from "../../contracts/session-families/session-family-document";
import * as cakeChatDigest from "../cake-chats/cakeChatDigest";
import * as undeliveredResults from "./undeliveredResults";
import { projectChatSessionId, resolve as resolveChat } from "../cake-chats/cakeChatLocations";
import * as chatTargets from "../cake-chats/cakeChatTargets";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import { acquireOptions } from "../project-sessions/projectSessionRuntime";

const UPDATE_BATCH_RETRY_MS = 60_000;

/**
 * Notification-mode results and never-admitted reference reports can schedule a batch.
 * Passive notices are human-input context only and never participate in scheduling.
 */
function pendingUpdateRecipients(document: SessionFamilyDocument): ReadonlySet<string> {
  const recipients = new Set<string>();
  for (const report of document.deferredReferences ?? [])
    if (!report.admissions && !report.attentionTodoId) recipients.add(report.recipientSessionId);
  for (const item of document.coordinatorDigest ?? [])
    if (!item.userInputOnly && !item.id.startsWith("board:"))
      recipients.add(item.coordinatorSessionId ?? CAKE_CHAT_SESSION_ID);
  return recipients;
}

/** Advisory cache facts, read the same way sessions.list reads them. Failure means unknown. */
const contextMetadata = Effect.fn("UpdateBatches.contextMetadata")(function* (sessionId: string) {
  const runtimes = yield* CakeSessionRuntimes;
  if (isCakeChatSessionId(sessionId)) {
    const configuration = yield* Effect.serviceOption(CakeChatConfiguration);
    if (Option.isNone(configuration)) return undefined;
    const location = yield* resolveChat(configuration.value.location, sessionId);
    return yield* runtimes.contextMetadata({ ...location, sessionId });
  }
  const { workingDirectory, sessionDirectory } = yield* findLocation({ sessionId });
  return yield* runtimes.contextMetadata({ workingDirectory, sessionDirectory, sessionId });
});

const cacheExpiry = (metadata: SessionContextMetadata | undefined, now: number) => {
  const context = sessionContextCost(metadata, now);
  return "estimatedExpiresAt" in context ? Date.parse(context.estimatedExpiresAt) : undefined;
};

/** Reconstruct a primary conversation when no opened Discussion runtime owns the target. */
const acquireRecipient = Effect.fn("UpdateBatches.acquireRecipient")(function* (sessionId: string) {
  if (isCakeChatSessionId(sessionId)) return yield* chatTargets.acquireAvailable(sessionId);
  const location = yield* findLocation({ sessionId });
  return yield* (yield* CakeSessionRuntimes).acquire(
    yield* acquireOptions({ location, sessionId, newSession: false }),
  );
});

/** A batch turn was admitted: settle exactly the items it carried and cancel the timer. */
const settleAdmittedBatch = Effect.fn("UpdateBatches.settleAdmittedBatch")(function* (
  handle: CakeSessionHandle,
  batch: UpdateBatch & { readonly turnId: string },
) {
  const storage = yield* SessionFamilyStorage;
  const carried = ((yield* storage.state()).passiveNotices ?? []).filter(
    (notice) => notice.admissionTurnId === batch.turnId && !notice.delivered,
  );
  if (carried.length)
    yield* storage.markPassiveNoticeAdmission(
      carried.map((notice) => notice.id),
      batch.turnId,
      true,
    );
  // The digest reminder's receipts were journaled with the admitted input.
  const admitted = handle.admittedDigestIds ? yield* handle.admittedDigestIds() : [];
  if (admitted.length) yield* storage.removeDigest(admitted);
  yield* storage.closeUpdateBatch(batch.recipientSessionId, batch.turnId);
});

const deliverBatch = Effect.fn("UpdateBatches.deliverBatch")(function* (
  recipientSessionId: string,
) {
  const storage = yield* SessionFamilyStorage;
  return yield* storage.withNoticeDelivery(
    recipientSessionId,
    "update-batch",
    Effect.gen(function* () {
      const batch = (yield* storage.state()).updateBatches?.find(
        (item) => item.recipientSessionId === recipientSessionId,
      );
      if (!batch) return;
      // An explicit stop or interrupted work awaiting review is not woken by deferred updates;
      // they ride along with the user's next message instead. The saved deadline stays as it is,
      // so the first pass after the conversation is available again delivers the batch.
      const journal = yield* (yield* RuntimeRecoveryStorage).get(recipientSessionId);
      if (journal?.state === "stopped" || journal?.state === "blocked") return;
      const presence = yield* Effect.serviceOption(CakeChatComposerPresence);
      if (Option.isSome(presence) && (yield* presence.value.holdsInterrupts(recipientSessionId)))
        return;
      const existing = yield* (yield* CakeSessionRuntimes)
        .acquireSession(recipientSessionId)
        .pipe(
          Effect.catch((error) =>
            error.operation === "acquireSession" ? Effect.succeed(undefined) : Effect.fail(error),
          ),
        );
      if (
        existing?.profile !== "DiscussionSession" &&
        (yield* undeliveredResults.isGone(recipientSessionId))
      ) {
        // A resolved conversation never receives deferred updates. Results that other sessions
        // owe it are shown on their to-dos; the rest is dropped.
        for (const item of (yield* storage.state()).coordinatorDigest ?? [])
          if (item.coordinatorSessionId === recipientSessionId && isOwedResult(item))
            yield* undeliveredResults.surface(
              { ...item, callerSessionId: recipientSessionId },
              "The session that asked for it was resolved or deleted",
            );
        return yield* storage.discardUpdates(recipientSessionId);
      }
      const handle =
        existing?.profile === "DiscussionSession"
          ? existing
          : yield* acquireRecipient(recipientSessionId);
      if (batch.turnId) {
        const receipt = handle.inputReceipt ? yield* handle.inputReceipt(batch.turnId) : undefined;
        if (receipt) {
          const admitted = { ...batch, turnId: batch.turnId };
          yield* storage.takePendingUpdates(
            recipientSessionId,
            settleAdmittedBatch(handle, admitted),
          );
          return;
        }
      }
      // Never steer or run beside active work; the batch waits and absorbs later items.
      const snapshot = yield* handle.snapshot();
      if (
        snapshot.streaming ||
        snapshot.queuePaused ||
        (yield* handle.currentTurnIds()).length ||
        (yield* handle.pendingMessages()).items.length
      )
        return;
      yield* storage.takePendingUpdates(
        recipientSessionId,
        Effect.gen(function* () {
          const state = yield* storage.state();
          // A user's message can have carried the updates since this delivery began.
          const batch = state.updateBatches?.find(
            (item) => item.recipientSessionId === recipientSessionId,
          );
          if (!batch) return;
          const references = (state.deferredReferences ?? []).filter(
            (item) => item.recipientSessionId === recipientSessionId && !item.attentionTodoId,
          );
          const reportPage = pendingReportPage(references);
          const digest = yield* cakeChatDigest.prepareUserMessage(handle, updateBatchReminder);
          if (!digest.digestIds.length && !references.some((item) => !item.admissions))
            return yield* storage.closeUpdateBatch(recipientSessionId);
          const text = addReferenceNotifications(digest.text, reportPage, references.length);
          const turnId = batch.turnId ?? crypto.randomUUID();
          // Record the attempt first so a restart reconciles this admission instead of resending.
          yield* storage.saveUpdateBatch({
            ...batch,
            turnId,
            digestIds: digest.digestIds,
            reportIds: reportPage.map((item) => item.id),
          });
          const presentation = pendingReportPresentation(reportPage);
          yield* handle.submit({
            turnId,
            delivery: supportsDelivery(snapshot, "queue") ? "follow-up" : "prompt",
            text,
            attachments: [],
            markdown: false,
            automaticTitle: false,
            internal: {
              _tag: "UpdateBatch",
              notices: [],
              reportNotices: presentation.notices,
              updates: presentation.updates,
              ...(digest.sessionReports.length && handle.profile === "CakeChatSession"
                ? { sessionReports: digest.sessionReports }
                : null),
              ...(digest.autoMergeSessionIds.length && handle.profile === "CakeChatSession"
                ? { autoMergeSessionIds: digest.autoMergeSessionIds }
                : null),
            },
          });
          yield* storage.closeUpdateBatch(recipientSessionId, turnId);
          yield* handle.publishSessionChanged();
        }),
      );
    }),
  );
});

/**
 * How delegated work merged goes to the session that delegated it. An automation run has ended by
 * then, and another session can be resolved, so the Project Chat hears of it instead, like of its own
 * work: beside the user's next message. Looks at each outcome once.
 */
const makeOutcomeRedirect = () => {
  const seen = new Set<string>();
  return Effect.fn("UpdateBatches.redirectOutcomes")(function* () {
    const storage = yield* SessionFamilyStorage;
    const { coordinatorDigest = [], sessionPurposes = [] } = yield* storage.state();
    for (const { id, sessionId, autoMergeOutcome, coordinatorSessionId } of coordinatorDigest) {
      if (!autoMergeOutcome || !coordinatorSessionId || seen.has(id)) continue;
      if (isPermanentChatId(coordinatorSessionId)) continue;
      const projectPath = sessionPurposes.find((item) => item.sessionId === sessionId)?.projectPath;
      const gone = yield* undeliveredResults
        .isGone(coordinatorSessionId)
        .pipe(
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning("Could not find who delegated merged work", error),
              undefined,
            ),
          ),
        );
      if (gone === undefined) continue;
      seen.add(id);
      if (gone && projectPath)
        yield* storage.redirectOutcomes([id], projectChatSessionId(projectPath));
    }
  });
};

/**
 * One application-owned worker. Each pass opens a timer for each conversation whose batch just
 * received its first item, cancels timers whose items were carried by a user message, and
 * delivers due batches. Timer records are durable, so a restart resumes the original deadline.
 * The next retry of a failed delivery stays in memory: saving it rewrites every session record.
 */
export const makePass = Effect.fn("UpdateBatches.makePass")(function* () {
  const storage = yield* SessionFamilyStorage;
  const redirectOutcomes = makeOutcomeRedirect();
  const retryAt = new Map<string, number>();

  return Effect.fn("UpdateBatches.runPass")(function* () {
    yield* redirectOutcomes();
    const state = yield* storage.state();
    const pending = pendingUpdateRecipients(state);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    for (const batch of state.updateBatches ?? [])
      if (!pending.has(batch.recipientSessionId))
        yield* storage.closeUpdateBatch(batch.recipientSessionId);
    for (const recipientSessionId of retryAt.keys())
      if (!pending.has(recipientSessionId)) retryAt.delete(recipientSessionId);
    for (const recipientSessionId of pending) {
      // Resolve decides first whether this conversation still takes anything.
      if (state.pendingWithdrawals?.includes(recipientSessionId)) continue;
      const batch = state.updateBatches?.find(
        (item) => item.recipientSessionId === recipientSessionId,
      );
      if (!batch) {
        const metadata = yield* contextMetadata(recipientSessionId).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        );
        yield* storage.saveUpdateBatch({
          recipientSessionId,
          openedAt: new Date(now).toISOString(),
          dueAt: new Date(updateBatchDueAt(now, cacheExpiry(metadata, now), now)).toISOString(),
        });
        continue;
      }
      if (now < Math.max(Date.parse(batch.dueAt), retryAt.get(recipientSessionId) ?? 0)) continue;
      retryAt.delete(recipientSessionId);
      yield* Effect.scoped(deliverBatch(recipientSessionId)).pipe(
        Effect.timeout("10 seconds"),
        Effect.catch((error) =>
          Effect.logWarning("Batched update delivery will retry", error).pipe(
            Effect.andThen(
              Effect.sync(() => retryAt.set(recipientSessionId, now + UPDATE_BATCH_RETRY_MS)),
            ),
          ),
        ),
      );
    }
  });
});
