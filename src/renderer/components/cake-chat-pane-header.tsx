import { observer, useStore } from "r-state-tree/react";
import { IconButton } from "@/components/ui/icon-button";
import { CloseIcon, CameraIcon } from "@/components/ui/icons";
import { RootStore } from "../stores/RootStore";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { SessionToolsGroup } from "./session-tools-group";
import { SessionArtifactMenu } from "./session-artifact-menu";
import { SideChatsMenu } from "./side-chats-menu";
import { SessionMoreMenu } from "./session-more-menu";
import { ConversationActivity } from "./conversation-activity";
import { WorkspaceModeControls } from "./workspace-mode-controls";

export interface CakeChatOverlayChrome {
  /** Puts the drop-down overlay away. */
  onClose(): void;
  /** Captures a screen region or display into the Cake Chat draft. */
  onCaptureScreenshot(): void;
  capturing: boolean;
}

export const CakeChatPaneHeader = observer(function CakeChatPaneHeader({
  session: paneSession,
  overlay,
}: {
  session: CakeChatSessionStore;
  overlay?: CakeChatOverlayChrome;
}) {
  const root = useStore(RootStore);
  const cakeChatCollection = root.cakeChatCollectionStore;
  const terminal = root.terminalStore;
  const queueShown = root.mergeQueueStore.shownProject !== undefined;
  return (
    <>
      {!queueShown && !paneSession.conversationSessionStore.chatStore.composerVisible && (
        <ConversationActivity
          sessionId={paneSession.sessionId}
          subagents={paneSession.subagentActivityStore}
          sideChat={paneSession.conversationSessionStore.sideChatStore}
        />
      )}
      {overlay ? (
        <>
          <SideChatsMenu store={paneSession} />
          <IconButton
            tooltip="Take screenshot"
            disabled={overlay.capturing}
            onClick={overlay.onCaptureScreenshot}
          >
            <CameraIcon />
          </IconButton>
          <IconButton tooltip="Close drop-down Cake Chat" onClick={overlay.onClose}>
            <CloseIcon />
          </IconButton>
        </>
      ) : (
        <SessionToolsGroup>
          {!queueShown && <SessionArtifactMenu session={paneSession} />}
          <WorkspaceModeControls
            mode={queueShown ? undefined : "normal"}
            terminalAvailable={terminal.available}
            terminalOpen={paneSession.sessionId === cakeChatCollection.sessionId && terminal.open}
            ideAvailable={cakeChatCollection.summaries.some(
              (chat) => chat.sessionId === paneSession.sessionId && chat.projectPath,
            )}
            onBackToAgent={() => void root.projectWorkbenchStore.presentationStore.backToAgent()}
            onOpenBrowser={() => void root.projectWorkbenchStore.presentationStore.openBrowser()}
            onOpenIde={() => void root.projectWorkbenchStore.presentationStore.openIde()}
            onToggleTerminal={() => void terminal.toggle()}
          />
          {!queueShown && (
            <SessionMoreMenu
              session={paneSession}
              chatStore={paneSession.conversationSessionStore.chatStore}
            />
          )}
        </SessionToolsGroup>
      )}
    </>
  );
});
