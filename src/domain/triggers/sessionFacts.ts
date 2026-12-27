import { DateTime, Effect, Option } from "effect";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type {
  SessionEnd,
  TriggerCondition,
  WatchedSession,
} from "../../contracts/triggers/trigger-data";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  RuntimeRecoveryStorage,
  savedTurnOutcome,
} from "../../services/storage/RuntimeRecoveryStorage";
import * as cakeChatLocations from "../cake-chats/cakeChatLocations";
import * as projectSessionMetadata from "../project-sessions/projectSessionMetadata";
import type { SessionFact } from "./conditions";

/** A session that starts its next message at once was not finished in between. */
const settleTime = 2_000;
const unfinished: SessionFact = { over: false };
const ends = {
  complete: "finished",
  failed: "failed",
  aborted: "stopped",
} as const satisfies Record<string, SessionEnd>;

export const sessionFact = Effect.fn("Triggers.sessionFact")(function* (sessionId: string) {
  const runtimes = yield* CakeSessionRuntimes;
  const live = yield* runtimes.liveSessions();
  const own = live.filter(
    (session) => session.sessionId === sessionId || session.ownerSessionId === sessionId,
  );
  if (own.some(({ working }) => working)) return unfinished;
  const gone: SessionFact = { over: true, end: "gone", eventId: `${sessionId}:gone`, last: true };
  const recovery = yield* Effect.serviceOption(RuntimeRecoveryStorage);
  const saved = Option.isSome(recovery)
    ? yield* recovery.value.get(sessionId).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  const summary = yield* isCakeChatSessionId(sessionId)
    ? Effect.gen(function* () {
        const { location } = yield* Effect.fromOption(
          yield* Effect.serviceOption(CakeChatConfiguration),
        );
        const chat = yield* cakeChatLocations.resolve(location, sessionId);
        const status = yield* runtimes.currentStatus({ ...chat, sessionId });
        return { ...status, resolved: false, running: status?.streaming === true };
      }).pipe(Effect.option)
    : projectSessionMetadata.lookup({ sessionId }).pipe(Effect.option);
  // It has no conversation to find until its first message is saved.
  if (summary._tag === "None") return own.length || saved ? unfinished : gone;
  const { resolved, running, recoveryIssue } = summary.value;
  // Cake ended while its background work ran. Recovery says so only once it opens the session.
  const lostWork = !own.length && saved?.background === "running";
  const outcome = lostWork
    ? "failed"
    : (summary.value.latestTurnOutcome ?? (saved && savedTurnOutcome(saved)));
  const endedAt = summary.value.lastCompletedAt ?? saved?.lastCompletedAt;
  if (resolved)
    return {
      over: true,
      end: outcome ? ends[outcome] : "resolved",
      eventId: `${sessionId}:resolved`,
      last: true,
    } satisfies SessionFact;
  if (running) return unfinished;
  if (recoveryIssue !== undefined)
    return { over: true, end: "failed", eventId: `${sessionId}:blocked` } satisfies SessionFact;
  if (!outcome) return unfinished;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  if (endedAt !== undefined && now - endedAt < settleTime) return unfinished;
  return {
    over: true,
    end: ends[outcome],
    eventId: `${sessionId}:${endedAt ?? 0}:${outcome}`,
  } satisfies SessionFact;
});

export const watchedSessions = (condition: TriggerCondition): readonly WatchedSession[] =>
  condition._tag === "SessionFinished"
    ? [condition.session]
    : condition._tag === "GroupFinished"
      ? condition.sessions
      : [];

export const gatherSessionFacts = Effect.fn("Triggers.gatherSessionFacts")(function* (
  conditions: readonly TriggerCondition[],
) {
  const ids = new Set(conditions.flatMap(watchedSessions).map(({ sessionId }) => sessionId));
  const facts = yield* Effect.forEach(
    ids,
    (sessionId) => sessionFact(sessionId).pipe(Effect.map((fact) => [sessionId, fact] as const)),
    { concurrency: 4 },
  );
  return new Map(facts);
});
