import { supportsDelivery } from "./automaticDelivery";
import { describeTurnStop, type TurnStop } from "../../contracts/conversations/turn-stop";
import { appendMessageReferences } from "../../contracts/conversations/message-reference-forwarding";
import { isReferenceNotification } from "../../contracts/conversations/reference-notification";
import * as projectTodoAttention from "../projects/projectTodoAttention";
import * as completionInbox from "../conversations/completionInbox";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { reportMessageId } from "../conversations/reportMessageId";
import { excerpt, lastMessage } from "../conversations/lastMessage";
import { inheritTaskInputProtection } from "../conversations/taskInputs";
import type {
  CakeChatLaunchStatus,
  SessionCompletionReport,
} from "../../contracts/project-sessions/session-reporting";
import { acquireOptions as acquireProjectSessionOptions } from "../project-sessions/projectSessionRuntime";
import * as projectSessionLocations from "../project-sessions/projectSessionLocations";
import * as projectSessionMetadata from "../project-sessions/projectSessionMetadata";
import { DateTime, Effect, Option, Schema } from "effect";
import { CakeChatComposerPresence } from "../../services/session-catalogs/CakeChatComposerPresence";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  deliverableReport,
  familyMember,
  type FamilyTurn,
  type SpawnedSession,
} from "../../contracts/session-families/session-family-document";
import * as chatTargets from "../cake-chats/cakeChatTargets";
import { respondentTitle } from "./respondentTitle";
import * as undeliveredResults from "./undeliveredResults";
import { SessionFamilyStorageError } from "../../contracts/storage/session-family-storage-errors";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import {
  encodeCrossSessionMessage,
  CrossSessionMessageMetadata,
  formatCrossSessionNoticeText,
  formatCrossSessionReportText,
  parseCrossSessionMessage,
  withLastMessage,
} from "../../contracts/conversations/cross-session-message";
const failure = (message: string) =>
  new SessionFamilyStorageError({ operation: "familyLifecycle", message });

const isCorrelationId = Schema.is(CrossSessionMessageMetadata.fields.threadId);
/** Saved recovery obligations can predate UUID message correlation (e.g. Durable
 * side-chat addresses). Adapt only the envelope; retain journal/receipt identities. */
const reportCorrelationId = (id: string) =>
  isCorrelationId(id) ? id : reportMessageId(`legacy-correlation:${id}`);

/** Read once and kept with the obligation: every attempt must send the same text. */
const withLastWords = Effect.fn("SessionFamilies.withLastWords")(function* (turn: FamilyTurn) {
  if (
    turn.lastMessage !== undefined ||
    // An answer needs no last words, whether the turn or a message of the session gives it.
    (turn.outcome === "complete" && (turn.report || turn.replyMessageIds?.length))
  )
    return turn;
  const last = yield* projectSessionMetadata.findLocation({ sessionId: turn.sessionId }).pipe(
    Effect.flatMap((location) => lastMessage(turn.sessionId, location)),
    Effect.timeout("3 seconds"),
    // The notice itself must arrive even if the session cannot be read.
    Effect.catch((error) =>
      Effect.logDebug("Could not read the last message of a stopped session", error).pipe(
        Effect.as(undefined),
      ),
    ),
  );
  const text = last?.text ? excerpt(last.text) : "";
  yield* (yield* SessionFamilyStorage).recordLastMessage(turn.turnId, text);
  return { ...turn, lastMessage: text };
});

export const deliver = Effect.fn("SessionFamilies.deliverNotice")(function* (turn: FamilyTurn) {
  const storage = yield* SessionFamilyStorage;
  if (!turn.outcome || turn.reported) return;
  // Retries, stale pass snapshots and further turns settled by the same answer owe nothing.
  const claimed = yield* storage.claimReportDelivery(turn.turnId);
  if (!claimed) return;
  turn = stoppedByRequester(claimed) ? claimed : yield* withLastWords(claimed);
  // Retain quiet results before touching either runtime or the source checkout.
  // A dead requester (including legacy Side Chats) must not hold this handoff open.
  if (
    !stoppedByRequester(turn) &&
    turn.resultDelivery === "notification" &&
    turn.report?.outcome !== "blocked"
  )
    return yield* (
      isCakeChatSessionId(turn.senderSessionId) ? deliverRequesterNotice : retainNotification
    )(
      turn,
      (yield* storage.state()).spawnedSessions.find((item) => item.sessionId === turn.sessionId),
    );
  const family =
    (yield* storage.familyForMember(turn.sessionId)) ??
    (yield* storage.familyForMember(turn.senderSessionId));
  if (stoppedByRequester(turn)) {
    const spawn = (yield* storage.state()).spawnedSessions.find(
      (item) => item.sessionId === turn.sessionId,
    );
    // It has not seen what was handed over, but that is no reason to interrupt it.
    if (deliverableReport(turn)) return yield* retainNotification(turn, spawn);
    // The requester stopped this work itself; telling it so would be noise. The obligation
    // is settled, and Cake Chat's launch status still records the neutral stop.
    if (isCakeChatSessionId(turn.senderSessionId) && spawn)
      yield* storage.recordLaunchReport(spawn.sessionId, {
        status: "stopped",
        summary: stoppedSummary(turn.stop),
        reportedAt: DateTime.formatIso(yield* DateTime.now),
      });
    yield* storage.completeNotice(turn.turnId);
    if (spawn)
      yield* (yield* SessionCatalogChanges).publish({
        _tag: "ProjectSessionChanged",
        sessionId: spawn.sessionId,
        projectPath: spawn.projectPath,
        workingDirectory: spawn.workingDirectory,
        resolved: false,
      });
    return;
  }
  if (isCakeChatSessionId(turn.senderSessionId))
    return yield* deliverRequesterNotice(
      turn,
      (yield* storage.state()).spawnedSessions.find((item) => item.sessionId === turn.sessionId),
    );
  if (!family) return yield* deliverRequesterNotice(turn, undefined);
  const senderMember = familyMember(family, turn.senderSessionId);
  const childMember = familyMember(family, turn.sessionId);
  if (!senderMember || !childMember) return yield* deliverRequesterNotice(turn, undefined);
  const locations = yield* projectSessionLocations.locations({ includeInactive: true });
  const senderLocation = locations.find(
    (item) =>
      item.projectPath === family.projectPath &&
      item.workingDirectory === senderMember.workingDirectory,
  );
  const childLocation = locations.find(
    (item) =>
      item.projectPath === family.projectPath &&
      item.workingDirectory === childMember.workingDirectory,
  );
  if (!senderLocation || !childLocation)
    return yield* new SessionFamilyStorageError({
      operation: "deliverNotice",
      message: `Session Family Working Directory unavailable: ${
        senderLocation ? childMember.workingDirectory : senderMember.workingDirectory
      }`,
    });
  const archive = yield* SessionArchiveStorage;
  if (
    (yield* resolutionNamespace(turn.senderSessionId, {
      cwd: senderMember.workingDirectory,
      activeRoot: senderLocation.sessionDirectory,
      resolvedRoot: senderLocation.resolvedSessionDirectory,
    })) !== "active"
  ) {
    // Resolve parks what a family owes itself, so this caller was resolved without the session.
    yield* undeliveredResults.surfaceTurn(turn, undefined, CALLER_GONE);
    return yield* storage.completeNotice(turn.turnId);
  }
  const sessions = yield* CakeSessionRuntimes;
  yield* storage.withMemberLock(
    turn.senderSessionId,
    Effect.gen(function* () {
      const status = yield* sessions.currentStatus({
        sessionId: turn.sessionId,
        workingDirectory: childMember.workingDirectory,
        sessionDirectory: childLocation.sessionDirectory,
      });
      if (
        !status?.streaming &&
        !status?.pending &&
        !(yield* archive.locate(turn.sessionId, {
          cwd: childMember.workingDirectory,
          activeRoot: childLocation.sessionDirectory,
          resolvedRoot: childLocation.resolvedSessionDirectory,
        }))
      )
        yield* storage.removeUnmaterializedChild(turn.sessionId);
    }),
  );
  const sender = yield* sessions.acquire(
    yield* acquireProjectSessionOptions({
      location: senderLocation,
      sessionId: turn.senderSessionId,
      newSession: false,
    }),
  );
  const reason =
    turn.outcome === "aborted" ? "canceled" : turn.outcome === "failed" ? "failed" : "stopped";
  const stoppedBy =
    turn.outcome === "aborted" && turn.stop ? describeTurnStop(turn.stop, "agent") : undefined;
  const report = deliverableReport(turn);
  const childSummary = yield* sessions
    .catalogEntry(
      {
        workingDirectory: childMember.workingDirectory,
        sessionDirectory: childLocation.sessionDirectory,
      },
      turn.sessionId,
    )
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
  yield* queueTurnCompletion(turn, undefined, childSummary?.title);

  const missingResponse = turn.outcome === "complete";
  const text = encodeCrossSessionMessage(
    report
      ? formatCrossSessionReportText(
          turn.sessionId,
          report.outcome,
          appendMessageReferences(
            withLastMessage(report.text, lastWords(turn)),
            report.resultMessageRef ? [report.resultMessageRef] : [],
          ),
        )
      : withLastMessage(
          formatCrossSessionNoticeText(
            turn.sessionId,
            missingResponse
              ? { kind: "no-reply", requestMessageId: turn.requestMessageId }
              : {
                  kind: "interrupted",
                  reason,
                  requestMessageId: turn.requestMessageId,
                  ...(stoppedBy ? { stoppedBy } : null),
                },
          ),
          lastWords(turn),
        ),
    {
      version: 1,
      messageId: reportMessageId(turn.turnId),
      threadId: reportCorrelationId(turn.threadId),
      sequence: 1,
      expectsResponse: false,
      generatedNotice: !report,
      ...(report?.resultMessageRef ? { sourceMessageRef: report.resultMessageRef } : null),
      ...(report ? { replyToMessageId: reportCorrelationId(turn.requestMessageId) } : null),
      sender: {
        sessionId: turn.sessionId,
        title: childSummary?.title ?? `Session ${turn.sessionId}`,
        kind: "project-session",
        projectName: childLocation.projectName,
        workingDirectory: childLocation.workingDirectory,
      },
    },
  );
  yield* deliverOutcome(turn, sender, text);
});

/** One receipt/retry policy for family parents and permanent chats. */
const deliverOutcome = Effect.fn("SessionFamilies.deliverOutcome")(function* (
  turn: FamilyTurn,
  sender: CakeSessionHandle,
  text: string,
) {
  const storage = yield* SessionFamilyStorage;
  return yield* storage.withNoticeDelivery(
    turn.senderSessionId,
    "family.outcome",
    Effect.gen(function* () {
      // Re-read the journal: a correlated explicit reply or queue withdrawal can have satisfied it since this pass began.
      const state = yield* storage.state();
      const current = state.turns.find((item) => item.turnId === turn.turnId && !item.reported);
      if (
        !current ||
        (state.pendingWithdrawals?.includes(current.sessionId) &&
          current.outcome === "aborted" &&
          !current.report)
      )
        return;
      turn = current;
      const messageId = reportMessageId(turn.turnId);
      // The explicit reply may have been compacted or paged out. Consult its
      // durable identity before deciding a second, automatic reply is owed.
      if (turn.outcome === "complete" && sender.inputReceipt) {
        for (const replyId of turn.replyMessageIds ?? []) {
          const receipt = yield* sender.inputReceipt(replyId);
          if (receipt === "pending") return;
          if (receipt === "consumed" || receipt === "canceled")
            return yield* storage.confirmResponse(replyId);
        }
      }
      const inputReceipt = sender.inputReceipt ? yield* sender.inputReceipt(messageId) : undefined;
      if (inputReceipt === "canceled" || inputReceipt === "consumed") {
        // Persisted admission receipts outlive queue edits and transcript compaction.
        yield* storage.completeNotice(turn.turnId);
        return;
      }
      if (inputReceipt === "pending") return;
      if (!isCakeChatSessionId(turn.senderSessionId))
        yield* inheritTaskInputProtection(turn.sessionId, turn.senderSessionId).pipe(
          Effect.mapError((error) => failure(error.message)),
        );
      if (turn.report?.outcome !== "blocked" && turn.resultDelivery === "notification") {
        yield* storage.completeNotice(turn.turnId);
        return;
      }
      const snapshot = yield* sender.snapshot();
      const receipt = snapshot.parts.find(
        (part) =>
          (part.kind === "context" || (part.kind === "text" && !part.deliveryState)) &&
          "crossSession" in part &&
          part.crossSession &&
          (part.crossSession.messageId === reportMessageId(turn.turnId) ||
            (turn.outcome === "complete" &&
              turn.replyMessageIds?.includes(part.crossSession.messageId))),
      );
      if (receipt && "crossSession" in receipt && receipt.crossSession) {
        if (turn.replyMessageIds?.includes(receipt.crossSession.messageId))
          yield* storage.confirmResponse(receipt.crossSession.messageId);
        else yield* storage.completeNotice(turn.turnId);
        return;
      }
      const queue = yield* sender.listQueuedMessages();
      const queuedMessages = [...queue.steering, ...queue.followUp];
      if (
        queuedMessages.some((content) => {
          const reply = parseCrossSessionMessage(content);
          return (
            turn.outcome === "complete" &&
            reply &&
            turn.replyMessageIds?.includes(reply.metadata.messageId)
          );
        })
      )
        return;
      if (queuedMessages.includes(text)) return;
      const active = yield* sender.currentTurnIds();
      if (
        active.includes(messageId) ||
        (turn.deliveryTurnId && active.includes(turn.deliveryTurnId))
      )
        return;
      const presence = yield* Effect.serviceOption(CakeChatComposerPresence);
      if (Option.isSome(presence) && (yield* presence.value.holdsInterrupts(turn.senderSessionId)))
        return;
      // Never jump ahead of human input. A recipient without a native queue
      // keeps its existing report obligation until idle, not a second input queue.
      const busy = snapshot.streaming || active.length > 0 || queuedMessages.length > 0;
      if (snapshot.queuePaused || (busy && !supportsDelivery(snapshot, "queue"))) return;
      // Resolve can park a handoff while a slow recipient is being inspected.
      // Do not retry or submit work from that stale delivery pass.
      if (
        !(yield* storage.state()).turns.some(
          (item) => item.turnId === turn.turnId && !item.reported,
        )
      )
        return;
      const deliveryTurnId = yield* sender.submit({
        turnId: messageId,
        delivery: busy ? "follow-up" : "prompt",
        text,
        attachments: [],
        markdown: false,
      });
      yield* storage.markNoticeAttempt(turn.turnId, deliveryTurnId);
    }),
  );
});

const CALLER_GONE = "The session that asked for it was resolved or deleted";

const lastWords = (turn: FamilyTurn) =>
  turn.outcome === "complete" && turn.report ? undefined : turn.lastMessage;

/** A deliberate stop by the session that is owed the result settles without a notice. */
const stoppedByRequester = (turn: FamilyTurn) =>
  turn.outcome === "aborted" &&
  turn.stop?.by === "session" &&
  turn.stop.sessionId === turn.senderSessionId;

const stoppedSummary = (stop: TurnStop | undefined) => {
  const text = stop ? describeTurnStop(stop, "agent") : "stopped";
  return (text.charAt(0).toUpperCase() + text.slice(1)).slice(0, 500);
};

const launchStatus = (
  turn: FamilyTurn,
  report: SessionCompletionReport | undefined,
): CakeChatLaunchStatus =>
  report
    ? report.outcome === "failed"
      ? "failed"
      : report.outcome === "blocked" || report.outcome === "stopped"
        ? report.outcome
        : "completed"
    : turn.outcome === "failed"
      ? "failed"
      : turn.outcome === "aborted" && !turn.stop
        ? "interrupted"
        : "stopped";

/** The line of a session that ended without a result has its last message as well. */
const digestSummary = (turn: FamilyTurn, report: SessionCompletionReport | undefined) => {
  const line = statusLine(turn, report);
  const last = lastWords(turn);
  return last && !report?.text.includes(last)
    ? `${line ? `${line.replace(/\.$/, "")}. ` : ""}Its last message: ${last}`.slice(0, 2000)
    : line;
};

/** One compact status line; Cake Chat reads the full report on demand. */
const statusLine = (turn: FamilyTurn, report: SessionCompletionReport | undefined) => {
  if (!report)
    return turn.outcome === "aborted"
      ? turn.stop
        ? stoppedSummary(turn.stop)
        : "canceled or interrupted"
      : "";
  const line = report.text
    .split("\n")
    .map((candidate) =>
      candidate
        .replace(/^[#>*\-\s]+/, "")
        .replaceAll("**", "")
        .trim(),
    )
    .find((candidate) => candidate.length > 0);
  if (!line) return "";
  // Never a bare ellipsis: name the cut and the full report behind the line's link.
  return line.length > 200
    ? `${line.slice(0, 140)}… [summary cut at 140 of ${line.length} characters; the full ${report.text.length}-character report is the linked source]`
    : line;
};

/** Reference-only reports are links; a cut list says so instead of silently dropping links. */
const REFERENCES_LIMIT = 6000;
const boundedReferences = (text: string) => {
  const flat = text.replace(/\s+/g, " ");
  if (flat.length <= REFERENCES_LIMIT) return flat;
  const shown = REFERENCES_LIMIT - 200;
  return `${flat.slice(0, shown)} [references truncated: showing ${shown} of ${flat.length} characters; the full list is the linked report]`;
};

/** The report behind a digest line: a permanent chat remembers it, and it outlives its session. */
const digestReport = (report: SessionCompletionReport | undefined) =>
  report ? { text: report.text } : undefined;

const queueTurnCompletion = Effect.fn("SessionFamilies.queueTurnCompletion")(function* (
  turn: FamilyTurn,
  spawn?: SpawnedSession,
  title?: string,
  notify?: boolean,
) {
  const report = deliverableReport(turn);
  const status = launchStatus(turn, report);
  const remembered = digestReport(report);
  yield* completionInbox.queue({
    ...(remembered ? { report: remembered } : null),
    id: turn.turnId,
    coordinatorSessionId: turn.senderSessionId,
    sessionId: turn.sessionId,
    title: (title ?? (yield* respondentTitle(turn.sessionId, spawn))).slice(0, 500),
    summary: digestSummary(turn, report).slice(0, 500),
    notify: notify ?? (turn.resultDelivery === "notification" && report?.outcome !== "blocked"),
    ...(report?.resultMessageRef
      ? { resultMessageRef: report.resultMessageRef }
      : report
        ? { resultText: report.text }
        : null),
    ...(report && isReferenceNotification(report.text)
      ? { references: boundedReferences(report.text) }
      : null),
    reportedAt: DateTime.formatIso(yield* DateTime.now),
    status,
    kind:
      status !== "completed"
        ? "blocked"
        : (turn.landingHold ??
          report?.resultKind ??
          (report?.outcome === "completed" ? "ready" : "investigation")),
  });
});

/** Durable quiet handling has no runtime/checkout dependency. The inbox retains
 * the exact source before settlement; both writes reconcile by the original turn ID. */
export const retainNotification = Effect.fn("SessionFamilies.retainNotification")(function* (
  turn: FamilyTurn,
  spawn?: SpawnedSession,
) {
  const storage = yield* SessionFamilyStorage;
  const current = (yield* storage.state()).turns.find(
    (item) => item.turnId === turn.turnId && !item.reported,
  );
  if (!current?.outcome) return;
  turn = current;
  yield* queueTurnCompletion(turn, spawn, undefined, true);
  const report = deliverableReport(turn);
  const remembered = digestReport(report);
  yield* storage.digestNotice(turn.turnId, {
    ...(remembered ? { report: remembered } : null),
    id: turn.turnId,
    coordinatorSessionId: turn.senderSessionId,
    sessionId: turn.sessionId,
    title: (yield* respondentTitle(turn.sessionId, spawn)).slice(0, 500),
    status: launchStatus(turn, report),
    summary: digestSummary(turn, report),
    reportedAt: DateTime.formatIso(yield* DateTime.now),
    ...(report?.resultMessageRef ? { resultMessageRef: report.resultMessageRef } : null),
  });
  if (spawn)
    yield* (yield* SessionCatalogChanges).publish({
      _tag: "ProjectSessionChanged",
      sessionId: spawn.sessionId,
      projectPath: spawn.projectPath,
      workingDirectory: spawn.workingDirectory,
      resolved: false,
    });
});

/**
 * Correlated results follow the chosen delivery mode. Notification settles into the quiet
 * inbox without starting a turn; explicit blockers retain actionable escalation.
 * Immediate deliveries wait while the user has unsent Cake Chat text (bounded by the presence
 * timeout); the worker retries every pass.
 */
const deliverRequesterNotice = Effect.fn("SessionFamilies.deliverRequesterNotice")(function* (
  turn: FamilyTurn,
  spawn: SpawnedSession | undefined,
) {
  const storage = yield* SessionFamilyStorage;
  const catalogs = yield* SessionCatalogChanges;
  const report = deliverableReport(turn);
  const status = launchStatus(turn, report);
  const launchReport = {
    status,
    summary: digestSummary(turn, report),
    reportedAt: DateTime.formatIso(yield* DateTime.now),
  };
  const text = encodeCrossSessionMessage(
    report
      ? formatCrossSessionReportText(
          turn.sessionId,
          report.outcome,
          appendMessageReferences(
            withLastMessage(report.text, lastWords(turn)),
            report.resultMessageRef ? [report.resultMessageRef] : [],
          ),
        )
      : withLastMessage(
          formatCrossSessionNoticeText(
            turn.sessionId,
            turn.outcome === "aborted" && turn.stop
              ? { kind: "stopped", stoppedBy: describeTurnStop(turn.stop, "agent") }
              : {
                  kind:
                    turn.outcome === "aborted"
                      ? "canceled"
                      : turn.outcome === "failed"
                        ? "failed"
                        : "no-result",
                },
          ),
          lastWords(turn),
        ),
    {
      version: 1,
      messageId: reportMessageId(turn.turnId),
      threadId: reportCorrelationId(turn.threadId),
      sequence: 1,
      expectsResponse: false,
      generatedNotice: !report,
      ...(report?.resultMessageRef ? { sourceMessageRef: report.resultMessageRef } : null),
      ...(report ? { replyToMessageId: reportCorrelationId(turn.requestMessageId) } : null),
      sender: {
        sessionId: turn.sessionId,
        title: yield* respondentTitle(turn.sessionId, spawn),
        kind: isCakeChatSessionId(turn.sessionId) ? "cake-chat" : "project-session",
        ...(spawn ? { workingDirectory: spawn.workingDirectory } : null),
      },
    },
  );
  const held =
    turn.resultDelivery === "notification" && isCakeChatSessionId(turn.senderSessionId)
      ? yield* storage.withNoticeDelivery(
          turn.senderSessionId,
          "family.attention-hold",
          projectTodoAttention.hold(
            {
              id: reportMessageId(turn.turnId),
              recipientSessionId: turn.senderSessionId,
              text,
              responseKey: turn.turnId,
              ...(report?.resultMessageRef ? { resultMessageRef: report.resultMessageRef } : null),
            },
            { sessionId: turn.sessionId },
            [turn.turnId],
          ),
        )
      : false;
  yield* queueTurnCompletion(turn, spawn, undefined, held ? false : undefined);
  const publishLaunch = spawn
    ? catalogs.publish({
        _tag: "ProjectSessionChanged",
        sessionId: spawn.sessionId,
        projectPath: spawn.projectPath,
        workingDirectory: spawn.workingDirectory,
        resolved: false,
      })
    : Effect.void;

  if (held) {
    if (spawn) yield* storage.recordLaunchReport(spawn.sessionId, launchReport);
    yield* publishLaunch;
    return;
  }
  if (turn.resultDelivery === "notification" && status !== "blocked")
    return yield* retainNotification(turn, spawn);
  const presence = yield* Effect.serviceOption(CakeChatComposerPresence);
  if (
    !turn.deliveryTurnId &&
    Option.isSome(presence) &&
    (yield* presence.value.holdsInterrupts(turn.senderSessionId))
  )
    return;
  if (yield* undeliveredResults.isGone(turn.senderSessionId)) {
    yield* undeliveredResults.surfaceTurn(turn, spawn, CALLER_GONE);
    if (spawn) yield* storage.recordLaunchReport(spawn.sessionId, launchReport);
    yield* storage.completeNotice(turn.turnId);
    return yield* publishLaunch;
  }
  // Cold permanent chats use their primary runtime; independent Project requesters use normal acquisition.
  const sender = isCakeChatSessionId(turn.senderSessionId)
    ? yield* chatTargets.acquireAvailable(turn.senderSessionId)
    : yield* Effect.gen(function* () {
        const target = yield* projectSessionMetadata.findLocation({
          sessionId: turn.senderSessionId,
        });
        const location = (yield* projectSessionLocations.locations({ includeInactive: true })).find(
          (item) => item.workingDirectory === target.workingDirectory,
        );
        if (!location) return yield* failure("Requester Working Directory unavailable");
        return yield* (yield* CakeSessionRuntimes).acquire(
          yield* acquireProjectSessionOptions({
            location,
            sessionId: turn.senderSessionId,
            newSession: false,
          }),
        );
      });

  if (spawn && !turn.deliveryTurnId)
    yield* storage.recordLaunchReport(spawn.sessionId, launchReport);
  yield* deliverOutcome(turn, sender, text);
  yield* publishLaunch;
});
