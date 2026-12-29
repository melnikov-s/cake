import { DateTime, Effect, Option } from "effect";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { ProjectSessionSummary } from "../../contracts/project-sessions/project-session-data";
import type { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type {
  SessionEnd,
  TriggerCondition,
  WatchedSession,
} from "../../contracts/triggers/trigger-data";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { hasLanded, isOpenWorktree } from "../../contracts/worktrees/managed-worktree-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  RuntimeRecoveryStorage,
  savedTurnOutcome,
} from "../../services/storage/RuntimeRecoveryStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import * as cakeChatLocations from "../cake-chats/cakeChatLocations";
import * as projectSessionMetadata from "../project-sessions/projectSessionMetadata";
import type { MergeFact, SessionFact, TriggerFacts } from "./conditions";

/** A session that starts its next message at once was not finished in between. */
const settleTime = 2_000;
const unfinished: SessionFact = { over: false };
const ends = {
  complete: "finished",
  failed: "failed",
  aborted: "stopped",
} as const satisfies Record<string, SessionEnd>;

const sessionFact = Effect.fn("Triggers.sessionFact")(function* (sessionId: string) {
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

/** The worktree that a session works in, if Cake manages one there. */
export const worktreeOf = Effect.fn("Triggers.worktreeOf")(function* ({
  workingDirectory,
}: Pick<ProjectSessionSummary, "workingDirectory">) {
  const worktrees = yield* Effect.serviceOption(ManagedWorktrees);
  if (Option.isNone(worktrees)) return undefined;
  const records = yield* worktrees.value.records();
  return records.find(({ worktreePath }) => worktreePath === workingDirectory);
});

const hasUnmergedWork = Effect.fn("Triggers.hasUnmergedWork")(function* (worktreePath: string) {
  const worktrees = yield* Effect.serviceOption(ManagedWorktrees);
  const status = Option.isSome(worktrees) ? yield* worktrees.value.status(worktreePath) : undefined;
  return status !== undefined && (status.aheadCount > 0 || status.dirtyCount > 0);
});

const mergeFact = Effect.fn("Triggers.mergeFact")(
  function* (
    sessionId: string,
    fresh: boolean,
  ): Effect.fn.Return<
    MergeFact,
    ManagedWorktreeError,
    Effect.Services<ReturnType<typeof sessionFact>>
  > {
    const found = yield* projectSessionMetadata.lookup({ sessionId }).pipe(Effect.option);
    const summary = Option.getOrUndefined(found);
    const record = summary && (yield* worktreeOf(summary));
    const landed = record && hasLanded(record);
    const merged = landed
      ? { merged: record.landedTargetCommit ?? record.landedSourceCommit ?? record.worktreePath }
      : null;
    if (record && !isOpenWorktree(record)) return { ...merged, closed: true };
    // Handed off, the work goes on in another session.
    const session = yield* sessionFact(summary?.handoff?.currentSessionId ?? sessionId);
    return {
      ...merged,
      ...(fresh && landed && (yield* hasUnmergedWork(record.worktreePath))
        ? { unmergedWork: true }
        : null),
      ...(session.over && session.last ? { closed: true } : null),
    };
  },
  // It keeps waiting, and the next look tries again.
  Effect.catch((error) =>
    Effect.logWarning("Could not see whether a session merged", error).pipe(
      Effect.as<MergeFact>({}),
    ),
  ),
);

export const watchedSessions = (condition: TriggerCondition): readonly WatchedSession[] =>
  condition._tag === "SessionFinished" || condition._tag === "SessionMerged"
    ? [condition.session]
    : condition._tag === "GroupFinished"
      ? condition.sessions
      : [];

/** `fresh`: for a trigger that is being set, which has to know what came before it. */
export const gatherSessionFacts = Effect.fn("Triggers.gatherSessionFacts")(function* (
  conditions: readonly TriggerCondition[],
  { fresh = false }: { readonly fresh?: boolean } = {},
) {
  const look = <A, E, R>(
    watched: readonly TriggerCondition[],
    read: (sessionId: string) => Effect.Effect<A, E, R>,
  ) =>
    Effect.forEach(
      new Set(watched.flatMap(watchedSessions).map(({ sessionId }) => sessionId)),
      (sessionId) => read(sessionId).pipe(Effect.map((fact) => [sessionId, fact] as const)),
      { concurrency: 4 },
    ).pipe(Effect.map((facts) => new Map(facts)));
  const merging = conditions.filter(({ _tag }) => _tag === "SessionMerged");
  const ending = conditions.filter(({ _tag }) => _tag !== "SessionMerged");
  const sessions = yield* look(ending, sessionFact);
  const merges = yield* look(merging, (sessionId) => mergeFact(sessionId, fresh));
  return {
    session: ({ sessionId }) => sessions.get(sessionId) ?? unfinished,
    merge: ({ sessionId }) => merges.get(sessionId) ?? {},
  } satisfies Pick<TriggerFacts, "session" | "merge">;
});
