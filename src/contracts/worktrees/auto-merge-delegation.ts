import { cakeChatSideChatParentId } from "../cake-chats/cake-chat-identity";
import {
  familyMember,
  type SessionFamilyDocument,
} from "../session-families/session-family-document";

interface DelegatedWork {
  readonly sessionId: string;
  readonly projectPath?: string;
}

/**
 * Who delegated this session, or undefined if nobody did. An agent can fork its own session as a
 * delegated one in the same worktree, and an ordinary session can take over one of My sessions.
 * Neither names a delegator, so a session cannot make itself delegated to get merged.
 */
export function delegatorOf(
  document: SessionFamilyDocument,
  { sessionId, projectPath }: DelegatedWork,
) {
  const relationship = document.sessionPurposes?.find((item) => item.sessionId === sessionId);
  if (
    relationship?.purpose !== "delegated" ||
    relationship.projectPath !== projectPath ||
    cakeChatSideChatParentId(sessionId)
  )
    return undefined;
  if (relationship.delegatedBySessionId !== undefined)
    return relationship.delegatedBySessionId ?? undefined;
  return (
    document.spawnedSessions.find((item) => item.sessionId === sessionId)?.requester.sessionId ??
    document.sessionParents?.find((item) => item.sessionId === sessionId && item.kind === undefined)
      ?.parentSessionId
  );
}

/**
 * Whether the project's settings decide how this session's finished work lands. The work of a
 * child in a Session Family goes to its parent, which decides about it.
 */
export const landsByProjectSettings = (document: SessionFamilyDocument, work: DelegatedWork) =>
  delegatorOf(document, work) !== undefined &&
  !document.families.some(
    (family) => familyMember(family, work.sessionId)?.parentSessionId !== undefined,
  );

/** Whether this Project Chat may hold the session's landing or put it on the fast track. */
export const isProjectChatDelegation = (
  document: SessionFamilyDocument,
  work: DelegatedWork & { readonly workspacePath: string },
  projectChatId: string,
) =>
  delegatorOf(document, work) === projectChatId &&
  document.spawnedSessions.some(
    (spawn) =>
      spawn.sessionId === work.sessionId &&
      spawn.projectPath === work.projectPath &&
      spawn.workingDirectory === work.workspacePath &&
      spawn.requester.kind === "cake-chat" &&
      spawn.requester.sessionId === projectChatId,
  );
