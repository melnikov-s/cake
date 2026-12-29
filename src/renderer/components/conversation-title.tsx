import { useContext } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { ConversationBreadcrumb } from "./conversation-breadcrumb";
import { SessionChatHomeButton } from "./session-chat-home-button";
import { ChatActionsContext, WorkspaceChromeContext } from "./ui/workspace-header";

/** The subagent that covers the main chat and names itself there. */
function shownWorker(root: RootStore) {
  const target = root.workspaceSession?.conversationSessionStore.sideChatStore.target;
  return target?.chatStore && target.navigationTarget?.kind === "subagent"
    ? target.navigationTarget
    : undefined;
}

/** The chat's buttons beside a `primaryOnly` title. A subagent's own header has them instead. */
export const PrimaryChatActions = observer(function PrimaryChatActions() {
  const actions = useContext(ChatActionsContext);
  const worker = shownWorker(useStore(RootStore));
  if (!actions || worker) return null;
  return (
    <div data-slot="chat-actions" className="ms-auto flex shrink-0 items-center gap-0.5">
      {actions}
    </div>
  );
});

/** Path to the displayed conversation, or to the subagent shown in its place. */
const ConversationTitle = observer(function ConversationTitle({
  primaryOnly = false,
}: {
  primaryOnly?: boolean;
}) {
  const root = useStore(RootStore);
  const session = root.workspaceSession;
  if (!session) return null;
  const worker = shownWorker(root);
  if (worker && primaryOnly) return null;
  return (
    <div className="flex h-full min-w-0 items-center gap-1">
      {!root.workspaceNavigatorStore.inCompanion && <SessionChatHomeButton />}
      <div className="h-full min-w-0 flex-1">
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
      </div>
    </div>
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
