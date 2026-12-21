import { observer, useStore } from "r-state-tree/react";
import { WorkspaceModeControls } from "@/components/workspace-mode-controls";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { SessionToolsGroup } from "./session-tools-group";
import { SessionArtifactMenu } from "./session-artifact-menu";
import { ConversationActivity } from "./conversation-activity";
import { SessionMoreMenu } from "./session-more-menu";
import { SessionChangesToggle } from "./session-changes-toggle";

export const ProjectWorkspaceControls = observer(function ProjectWorkspaceControls({
  session,
  mode,
  browserMode,
}: {
  session: ProjectSessionStore;
  mode: Exclude<ProjectSessionStore["presentationMode"], "normal">;
  browserMode: boolean;
}) {
  const root = useStore(RootStore);
  const store = root.projectWorkbenchStore;
  const terminal = root.terminalStore;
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
        <WorkspaceModeControls
          mode={mode}
          terminalAvailable={terminal.available}
          terminalOpen={terminal.open}
          browserHost={browserMode}
          localWorkspace={!session.remoteWorkspace}
          onBackToAgent={() => void store.presentationStore.backToAgent()}
          onOpenBrowser={() => void store.presentationStore.openBrowser()}
          onOpenIde={() => void store.presentationStore.openIde()}
          onToggleTerminal={() => void terminal.toggle()}
        />
        <SessionMoreMenu
          session={session}
          chatStore={session.conversationSessionStore.chatStore}
          onOpenSideChat={() => root.workspaceNavigatorStore.showChat()}
        />
      </SessionToolsGroup>
    </>
  );
});
