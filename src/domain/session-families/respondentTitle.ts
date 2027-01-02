import { Effect } from "effect";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { SpawnedSession } from "../../contracts/session-families/session-family-document";
import { sessionTitle } from "../triggers/agentConditions";

/** Names the session that owes a result. A permanent chat is not launched, so it has no launch title. */
export const respondentTitle = Effect.fn("SessionFamilies.respondentTitle")(function* (
  sessionId: string,
  spawn: SpawnedSession | undefined,
) {
  if (isCakeChatSessionId(sessionId)) return yield* sessionTitle(sessionId);
  return spawn?.title ?? `Session ${sessionId}`;
});
