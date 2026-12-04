import { isProjectChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { WorkspaceModeControls } from "./workspace-mode-controls";
import { SessionMoreMenu } from "./session-more-menu";
import { SessionToolsGroup } from "./session-tools-group";
import { SessionArtifactMenu } from "./session-artifact-menu";
import { ConversationActivity } from "./conversation-activity";

export const CakeChatWorkspaceControls = observer(function CakeChatWorkspaceControls({
  session,
  mode,
  browserMode,
}: {
  session: CakeChatSessionStore;
  mode: "browser" | "vscode" | "canvas";
  browserMode: boolean;
}) {
  const root = useStore(RootStore);
  const presentation = root.projectWorkbenchStore.presentationStore;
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
      <SessionToolsGroup>
        <SessionArtifactMenu session={session} />
        <WorkspaceModeControls
          mode={mode}
          terminalAvailable={terminal.available}
          terminalOpen={terminal.open}
          browserHost={browserMode}
          ideAvailable={Boolean(root.workspaceProjectPath)}
          onBackToAgent={() => {
            if (mode === "canvas") root.projectCanvasStore.closeReview();
            void presentation.backToAgent();
          }}
          onOpenBrowser={() => void presentation.openBrowser()}
          onOpenIde={() => void presentation.openIde()}
          onOpenCanvas={
            isProjectChatSessionId(session.sessionId)
              ? () => {
                  root.projectCanvasStore.closeReview();
                  void presentation.openCanvas();
                }
              : undefined
          }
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
