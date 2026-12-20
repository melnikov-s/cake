import { Effect, Option } from "effect";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import {
  ProjectSessionError,
  type ProjectSessionTarget,
} from "../../contracts/project-sessions/project-session-data";
import { ResolutionRejected } from "../../contracts/project-sessions/project-session-resolution";
import {
  familyMemberIds,
  isWithdrawableRequest,
  type FamilyTurn,
} from "../../contracts/session-families/session-family-document";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { assertParentIdle } from "../subagents/subagentLifetime";
import * as lifecycle from "./projectSessionLifecycle";
import { archiveLocation, asError, findLocation } from "./projectSessionMetadata";

const blocked = (sessionId: string, reason: string) =>
  new ResolutionRejected({
    sessionIds: [sessionId],
    operation: "resolve",
    message: `Session ${sessionId}: ${reason}`,
  });

const deliveryBlocked = (turn: FamilyTurn) =>
  blocked(
    turn.sessionId,
    `check the undelivered result for ${turn.senderSessionId} before resolving.${turn.deliveryError ? ` Delivery failed: ${turn.deliveryError.split("\n", 1)[0]}` : ""}`,
  );

/** Only a human Resolve may stop Pi. Acquire the queue leases and join cleanup outside
 * the family lock: the running tool may itself need that lock to finish. */
export const setResolved = Effect.fn("ProjectSessions.setResolvedFromUser")(function* (
  target: ProjectSessionTarget,
  resolved: boolean,
) {
  if (!resolved) return yield* lifecycle.restore(target);
  const storage = yield* SessionFamilyStorage;
  const family = yield* storage.familyForMember(target.sessionId).pipe(asError("resolve"));
  if (family && family.parentSessionId !== target.sessionId)
    return yield* blocked(
      target.sessionId,
      `resolve the family from parent ${family.parentSessionId}.`,
    );
  const root = yield* findLocation(target);
  const namespace = yield* (yield* SessionArchiveStorage)
    .locate(target.sessionId, archiveLocation(root))
    .pipe(asError("resolve"));
  if (!namespace)
    return yield* blocked(target.sessionId, "activate the Draft before resolving it.");
  if (namespace === "resolved") return;
  const ids = family ? familyMemberIds(family) : [target.sessionId];
  const outstanding = storage.state().pipe(
    asError("resolve"),
    Effect.map((state) =>
      state.turns.filter((turn) => ids.includes(turn.sessionId) && !turn.reported),
    ),
  );
  for (const turn of yield* outstanding)
    if (!isWithdrawableRequest(turn)) return yield* deliveryBlocked(turn);
  const members = yield* Effect.forEach(ids, (sessionId) =>
    Effect.gen(function* () {
      const location = sessionId === target.sessionId ? root : yield* findLocation({ sessionId });
      return { sessionId, ...location };
    }),
  );
  const sessions = yield* CakeSessionRuntimes;
  const coordination = yield* SessionCoordination;
  const { records, verifiedQueues, withdraw } = yield* sessions.prepareResolution(members).pipe(
    Effect.mapError((cause) =>
      cause.reason === "resolution-blocked"
        ? new ResolutionRejected({
            operation: "resolve",
            sessionIds: ids,
            message: cause.message,
          })
        : new ProjectSessionError({ operation: "resolve", message: cause.message }),
    ),
  );
  const withdrawUnderLock = Effect.fn("ProjectSessions.withdrawUnderLock")(function* (
    current: readonly string[],
  ) {
    if (ids.length !== current.length || !ids.every((id) => current.includes(id)))
      return yield* blocked(
        target.sessionId,
        "family membership changed. Check the family and retry Resolve.",
      );
    for (const member of members) {
      const { sessionId } = member;
      yield* assertParentIdle(sessionId, "user-resolve").pipe(asError("resolve"));
      const status = yield* sessions.currentStatus(member);
      if (
        status?.streaming ||
        (status?.pending &&
          !verifiedQueues.has(sessionId) &&
          !records.some((record) => record.sessionId === sessionId && record.inputs.length))
      )
        return yield* blocked(
          sessionId,
          "the turn or queue is still changing. Wait for Stop to finish and retry Resolve.",
        );
      if (status && !status.persisted)
        return yield* blocked(sessionId, "save the session before resolving it.");
    }
    const state = yield* storage.state().pipe(asError("resolve"));
    const turns = state.turns.filter((turn) => ids.includes(turn.sessionId) && !turn.reported);
    const mismatch = (id: string, request: string) =>
      blocked(
        id,
        `cannot verify request ${request}. Check its sender, recipient and thread before resolving.`,
      );
    yield* coordination.checkStorage().pipe(asError("resolve"));
    for (const turn of turns) {
      if (!isWithdrawableRequest(turn)) return yield* deliveryBlocked(turn);
      const record = records.find((item) => item.sessionId === turn.sessionId);
      const input = record?.inputs.find((item) => item.turnId === turn.turnId);
      const envelope = input && parseCrossSessionMessage(input.text)?.metadata;
      const canceled = record?.canceledInputIds?.includes(turn.turnId);
      const saved = record?.canceledRequests?.find((item) => item.turnId === turn.turnId);
      const receipts = yield* coordination.receipts(turn.turnId, turn.requestMessageId);
      // The durable envelope lives in this recipient's journal. If Stop has
      // consumed it, require the matching cancellation identity or coordination
      // receipt. A turn ID alone is not evidence of who requested what.
      if (
        !record ||
        (input
          ? !envelope ||
            !envelope.expectsResponse ||
            envelope.messageId !== turn.requestMessageId ||
            envelope.sender.sessionId !== turn.senderSessionId ||
            envelope.threadId !== turn.threadId
          : !canceled || (!saved && !receipts.length)) ||
        (saved &&
          (saved.messageId !== turn.requestMessageId ||
            saved.senderSessionId !== turn.senderSessionId ||
            saved.threadId !== turn.threadId))
      )
        return yield* mismatch(turn.sessionId, turn.requestMessageId);
      for (const { thread, message } of receipts) {
        if (
          thread.threadId !== turn.threadId ||
          message.messageId !== turn.requestMessageId ||
          message.turnId !== turn.turnId ||
          message.senderSessionId !== turn.senderSessionId ||
          message.targetSessionId !== turn.sessionId ||
          !thread.participants.includes(turn.sessionId) ||
          !thread.participants.includes(turn.senderSessionId)
        )
          return yield* mismatch(turn.sessionId, turn.requestMessageId);
        const outcome = yield* coordination.outcome(message);
        if (outcome && outcome !== "aborted") return yield* deliveryBlocked(turn);
      }
    }
    for (const record of records)
      for (const input of record.inputs) {
        const message = parseCrossSessionMessage(input.text)?.metadata;
        if (
          state.turns.some(
            (turn) =>
              turn.deliveryTurnId === input.turnId ||
              turn.replyMessageIds?.includes(message?.messageId ?? input.turnId),
          )
        )
          return yield* blocked(
            record.sessionId,
            "a queued reply still has a delivery receipt. Check delivery before resolving.",
          );
        if (
          state.turns.some(
            (turn) => turn.turnId === input.turnId && turn.sessionId !== record.sessionId,
          ) ||
          state.boardDeliveries?.some(
            (item) => item.turnId === input.turnId && item.recipientSessionId !== record.sessionId,
          )
        )
          return yield* mismatch(record.sessionId, input.turnId);
        if (turns.some((turn) => turn.turnId === input.turnId)) continue;
        for (const { thread, message: receipt } of yield* coordination.receipts(
          input.turnId,
          message?.messageId ?? input.turnId,
        )) {
          if (
            !message ||
            thread.threadId !== message.threadId ||
            receipt.messageId !== message.messageId ||
            receipt.turnId !== input.turnId ||
            receipt.senderSessionId !== message.sender.sessionId ||
            receipt.targetSessionId !== record.sessionId ||
            !thread.participants.includes(record.sessionId) ||
            !thread.participants.includes(receipt.senderSessionId)
          )
            return yield* mismatch(record.sessionId, input.turnId);
          const outcome = yield* coordination.outcome(receipt);
          if (outcome && outcome !== "aborted")
            return yield* blocked(
              record.sessionId,
              "a saved result has not settled. Check its delivery before resolving.",
            );
        }
      }
    // A previous Stop can already have a notice in flight between reading the
    // obligation and recording the delivery receipt. Never wait for that worker:
    // it can itself be waiting on our queue or family admission lock.
    const needsFence =
      turns.length ||
      verifiedQueues.size ||
      records.some((record) => record.inputs.length) ||
      state.pendingWithdrawals?.some((id) => ids.includes(id));
    let authorize = Effect.gen(function* () {
      if (needsFence && !(yield* storage.beginWithdrawal(ids, turns).pipe(asError("resolve"))))
        return yield* blocked(
          target.sessionId,
          "a reply changed. Check its delivery and retry Resolve.",
        );
      // These operations are idempotent. Finish them while the original inputs
      // are still available so retry never has to infer a receipt from draft text.
      for (const request of state.autoMergeRequests ?? []) {
        if (ids.includes(request.sessionId) && request.readyToMerge && request.state !== "landed")
          yield* storage
            .invalidateAutoMerge(request.workspacePath, request.id, "Session resolved by the user")
            .pipe(asError("resolve"));
      }
      for (const record of records)
        for (const input of record.inputs) {
          if (parseCrossSessionMessage(input.text))
            yield* coordination.settleTurn(input.turnId, "aborted").pipe(asError("resolve"));
          if (state.boardDeliveries?.some((item) => item.turnId === input.turnId))
            yield* storage.updateBoardDelivery(input.turnId, "canceled").pipe(asError("resolve"));
        }
      for (const id of ids)
        if (
          state.boardDeliveries?.some(
            (item) =>
              item.recipientSessionId === id && ["pending", "deferred"].includes(item.status),
          )
        )
          yield* storage.setBoardDeliveryPaused(id, true).pipe(asError("resolve"));
    });
    const recipients = new Set(
      turns.filter((turn) => turn.outcome === "aborted").map((turn) => turn.senderSessionId),
    );
    for (const recipient of recipients) {
      const guarded = storage.withNoticeDeliveryIfAvailable(recipient, "family.resolve", authorize);
      authorize = Effect.gen(function* () {
        if (Option.isNone(yield* guarded))
          return yield* blocked(
            recipient,
            "a notice is being delivered. Check delivery and retry Resolve.",
          );
      });
    }
    yield* withdraw(authorize).pipe(
      Effect.mapError((cause) =>
        cause instanceof ResolutionRejected || cause instanceof ProjectSessionError
          ? cause
          : cause.reason === "resolution-blocked"
            ? blocked(target.sessionId, cause.message)
            : new ProjectSessionError({ operation: "resolve", message: cause.message }),
      ),
    );
    if (needsFence && !(yield* storage.withdrawStoppedTurns(ids, turns).pipe(asError("resolve"))))
      return yield* blocked(
        target.sessionId,
        "a reply changed during withdrawal. Check delivery and retry Resolve.",
      );
  });
  // Explicit resolution is not permission to retire unlanded work, including in
  // outside-Cake landing mode. Keep normal verified retirement for landed checkouts.
  const preserveWork = members.some(
    ({ managedWorktree }) => managedWorktree && managedWorktree.state !== "landed",
  );
  yield* lifecycle.resolve(target, { preserveWork, withdraw: withdrawUnderLock });
}, Effect.scoped);
