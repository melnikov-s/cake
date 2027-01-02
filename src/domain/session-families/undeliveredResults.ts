import { Effect } from "effect";
import {
  isCakeChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type {
  FamilyTurn,
  SpawnedSession,
} from "../../contracts/session-families/session-family-document";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import * as discussionSessionReferences from "../discussion-sessions/discussionSessionReferences";
import { archiveLocation, findLocation } from "../project-sessions/projectSessionMetadata";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import * as todos from "../projects/projectTodos";
import { respondentTitle } from "./respondentTitle";

/** Whether a conversation is resolved or deleted, so that nobody reads what it receives. */
export const isGone = Effect.fn("UndeliveredResults.isGone")(function* (sessionId: string) {
  if (isCakeChatSideChatId(sessionId))
    return yield* discussionSessionReferences.lookup(sessionId).pipe(
      Effect.map(({ reference }) => reference.resolved),
      // Delivery itself reports what is wrong with a Side Chat that can't be looked up.
      Effect.orElseSucceed(() => false),
    );
  if (isCakeChatSessionId(sessionId)) return false;
  const location = yield* findLocation({ sessionId }).pipe(
    Effect.catchIf(
      (error) => error.missing === true,
      () => Effect.succeed(undefined),
    ),
  );
  return (
    !location || (yield* resolutionNamespace(sessionId, archiveLocation(location))) !== "active"
  );
});

/**
 * Tells the user of a result that did not reach the session that asked for it. The turn's ID makes
 * it one report, also if Cake stops before the obligation is settled.
 */
export const surface = Effect.fn("UndeliveredResults.surface")(function* (
  result: {
    readonly id: string;
    readonly sessionId: string;
    readonly callerSessionId: string;
    readonly title?: string | undefined;
    readonly resultMessageRef?: string | undefined;
  },
  problem: string,
) {
  const { sessionId, callerSessionId, resultMessageRef } = result;
  const state = yield* (yield* SessionFamilyStorage).state();
  const spawn = state.spawnedSessions.find((item) => item.sessionId === sessionId);
  const title = result.title ?? (yield* respondentTitle(sessionId, spawn));
  const report = {
    sessionIds: [sessionId, callerSessionId],
    id: result.id,
    reason: `Undelivered: read how “${title.slice(0, 200)}” ended. ${problem}.`,
    ...(resultMessageRef
      ? { source: { ref: resultMessageRef, title: `Result: ${title}`.slice(0, 500) } }
      : null),
  };
  if (yield* todos.surfaceUndelivered(report)) return;
  const projectPath =
    spawn?.projectPath ??
    state.sessionPurposes?.find((item) => item.sessionId === sessionId)?.projectPath;
  if (projectPath) {
    yield* todos.ensureSession(projectPath, sessionId, title, "");
    if (yield* todos.surfaceUndelivered(report)) return;
  }
  yield* Effect.logWarning("A result reached neither its caller nor a to-do").pipe(
    Effect.annotateLogs({ sessionId, callerSessionId, turnId: result.id }),
  );
});

export const surfaceTurn = (turn: FamilyTurn, spawn: SpawnedSession | undefined, problem: string) =>
  surface(
    {
      id: turn.turnId,
      sessionId: turn.sessionId,
      callerSessionId: turn.senderSessionId,
      title: spawn?.title,
      resultMessageRef: turn.report?.resultMessageRef,
    },
    problem,
  );
