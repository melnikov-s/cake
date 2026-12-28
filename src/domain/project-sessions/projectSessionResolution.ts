import { Effect } from "effect";
import {
  SessionArchiveStorage,
  type SessionArchiveLocation,
} from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";

export const resolvedFamilyMessage =
  "This Session Family is resolved. In Resolved sessions, open the parent session’s menu and choose Unresolve. Then try again.";

/** Only standalone sessions and family roots own lifecycle state. A child's
 * transcript namespace is a storage detail, never a resolution authority. */
export const resolutionNamespace = Effect.fn("ProjectSessions.resolutionNamespace")(function* (
  sessionId: string,
  location: SessionArchiveLocation,
) {
  const family = yield* (yield* SessionFamilyStorage).familyForMember(sessionId);
  return yield* (yield* SessionArchiveStorage).locate(
    family?.parentSessionId ?? sessionId,
    family ? { ...location, cwd: family.workingDirectory } : location,
  );
});

/** Whether a session, or the family it belongs to, was resolved, wherever its files are now. */
export const isResolved = Effect.fn("ProjectSessions.isResolved")(function* (sessionId: string) {
  const family = yield* (yield* SessionFamilyStorage).familyForMember(sessionId);
  const archive = yield* SessionArchiveStorage;
  return (yield* archive.resolvedProjectEntry(family?.parentSessionId ?? sessionId)) !== undefined;
});
