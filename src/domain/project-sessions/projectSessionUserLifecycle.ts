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
  const { records, withdraw } = yield* sessions.prepareResolution(members).pipe(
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
      yield* assertParentIdle(sessionId).pipe(asError("resolve"));
      const status = yield* sessions.currentStatus(member);
      if (
        status?.streaming ||
        (status?.pending &&
          !records.some((record) => record.sessionId === sessionId && record.inputs.length))
      )
        return yield* blocked(
          sessionId,
          "the turn or queue is still changing. Wait for Stop to finish and retry Resolve.",
        );
      if (status && !status.persisted)
        return yield* blocked(sessionId, "save the session before resolving it.");
    }
    const turns = yield* outstanding;
    for (const turn of turns) {
      const record = records.find((item) => item.sessionId === turn.sessionId);
      if (!isWithdrawableRequest(turn)) return yield* deliveryBlocked(turn);
      if (
        !record?.inputs.some((item) => item.turnId === turn.turnId) &&
        !record?.canceledInputIds?.includes(turn.turnId)
      )
        return yield* blocked(
          turn.sessionId,
          `cannot verify withdrawal of request ${turn.requestMessageId}. Check delivery to ${turn.senderSessionId} before resolving.`,
        );
    }
    const state = yield* storage.state().pipe(asError("resolve"));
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
        if (!message) continue;
        yield* coordination.checkStorage().pipe(asError("resolve"));
        const thread = yield* coordination.get(message.threadId);
        const receipt = thread?.messages.find((item) => item.turnId === input.turnId);
        const outcome = receipt && (yield* coordination.outcome(receipt));
        if (outcome && outcome !== "aborted")
          return yield* blocked(
            record.sessionId,
            "a saved result has not settled. Check its delivery before resolving.",
          );
      }
    // A previous Stop can already have a notice in flight between reading the
    // obligation and recording the delivery receipt. Never wait for that worker:
    // it can itself be waiting on our queue or family admission lock.
    let authorize = Effect.gen(function* () {
      if (turns.length && !(yield* storage.withdrawStoppedTurns(turns).pipe(asError("resolve"))))
        return yield* blocked(
          target.sessionId,
          "a reply changed. Check its delivery and retry Resolve.",
        );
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
          (item) => item.recipientSessionId === id && ["pending", "deferred"].includes(item.status),
        )
      )
        yield* storage.setBoardDeliveryPaused(id, true).pipe(asError("resolve"));
  });
  // Explicit resolution is not permission to retire unlanded work, including in
  // outside-Cake landing mode. Keep normal verified retirement for landed checkouts.
  const preserveWork = members.some(
    ({ managedWorktree }) => managedWorktree && managedWorktree.state !== "landed",
  );
  yield* lifecycle.resolve(target, { preserveWork, withdraw: withdrawUnderLock });
}, Effect.scoped);
