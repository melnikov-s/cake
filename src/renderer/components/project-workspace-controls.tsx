import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { SessionToolsGroup } from "./session-tools-group";
import { SessionArtifactMenu } from "./session-artifact-menu";
import { ConversationActivity } from "./conversation-activity";
import { SessionChangesToggle } from "./session-changes-toggle";
import { SideChatsMenu } from "./side-chats-menu";
import { TerminalButton } from "./terminal-button";

export const ProjectWorkspaceControls = observer(function ProjectWorkspaceControls({
  session,
}: {
  session: ProjectSessionStore;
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
      {!session.remoteWorkspace && <SessionChangesToggle session={session} />}
      <SessionToolsGroup>
        <SessionArtifactMenu session={session} />
        {!session.remoteWorkspace && <TerminalButton />}
        <SideChatsMenu
          store={session}
          countPlacement="inline"
          onOpen={() => root.workspaceNavigatorStore.showChat()}
        />
      </SessionToolsGroup>
    </>
  );
});
