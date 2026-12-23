import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { ConversationBreadcrumb } from "./conversation-breadcrumb";

/** Title-bar path to the displayed conversation, or to the subagent shown in its place. */
export const ConversationTitle = observer(function ConversationTitle() {
  const root = useStore(RootStore);
  const session = root.workspaceSession;
  if (!session) return null;
  const target = session.conversationSessionStore.sideChatStore.target;
  const worker =
    target?.chatStore && target.navigationTarget?.kind === "subagent"
      ? target.navigationTarget
      : undefined;
  return (
    <ConversationBreadcrumb
      sessionId={worker?.sessionId ?? session.sessionId}
      target={
        worker ?? {
          kind: isCakeChatSessionId(session.sessionId) ? "cake-chat" : "project-session",
          sessionId: session.sessionId,
        }
      }
      // A worker opened from a nested discussion belongs to that owner, not the primary session.
      owningProjectPath={worker ? root.workspaceProjectPath : undefined}
    />
  );
});
