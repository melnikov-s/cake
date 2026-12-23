import { useContext } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { ConversationBreadcrumb } from "./conversation-breadcrumb";
import { WorkspaceChromeContext } from "./ui/workspace-header";

/** Path to the displayed conversation, or to the subagent shown in its place. */
const ConversationTitle = observer(function ConversationTitle({
  primaryOnly = false,
}: {
  primaryOnly?: boolean;
}) {
  const root = useStore(RootStore);
  const session = root.workspaceSession;
  if (!session) return null;
  const target = session.conversationSessionStore.sideChatStore.target;
  const worker =
    target?.chatStore && target.navigationTarget?.kind === "subagent"
      ? target.navigationTarget
      : undefined;
  if (worker && primaryOnly) return null;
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

/**
 * The title for a main chat's own header. Undefined where a pane header already has it.
 * `primaryOnly` omits it while a subagent, which names itself, covers the conversation.
 */
export function useChatTitle(primaryOnly = false) {
  return useContext(WorkspaceChromeContext)?.titleInChat ? (
    <ConversationTitle primaryOnly={primaryOnly} />
  ) : undefined;
}
