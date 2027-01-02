import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { SessionToolsGroup } from "./session-tools-group";
import { ConversationActivity } from "./conversation-activity";
import { ConversationTools } from "./conversation-tools";

export const CakeChatWorkspaceControls = observer(function CakeChatWorkspaceControls({
  session,
}: {
  session: CakeChatSessionStore;
}) {
  const root = useStore(RootStore);
  return (
    <>
      {!session.conversationSessionStore.chatStore.composerVisible && (
        <ConversationActivity
          sessionId={session.sessionId}
          subagents={session.subagentActivityStore}
          sideChat={session.conversationSessionStore.sideChatStore}
          onOpen={() => session.showWorkspaceChatSidebar()}
        />
      )}
      {!root.workspaceNavigatorStore.tabs && (
        <SessionToolsGroup>
          <ConversationTools
            session={session}
            onOpen={() => root.workspaceNavigatorStore.showChat()}
          />
        </SessionToolsGroup>
      )}
    </>
  );
});
