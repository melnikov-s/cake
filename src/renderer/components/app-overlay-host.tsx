import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import type { useAppFullscreenResponse } from "../hooks/use-app-fullscreen-response";
import { readAnswerTags } from "../../utils/message-answers";
import { projectTranscriptBehaviorFor } from "../lib/project-transcript-behavior";
import { AgentAvailabilityNotice } from "./agent-availability-notice";
import { AppNotifications } from "./app-notifications";
import { ExtensionRequestDialog } from "./extension-request-dialog";
import { FastTrackDialog } from "./fast-track-dialog";
import { FullscreenMessage } from "./fullscreen-message";
import { MessageReferencePreview } from "./message-reference-preview";
import { FileLocationPreview } from "./file-location-preview";
import { AttachmentReferencePreview } from "./attachment-reference-preview";
import { QuakeTerminal } from "./quake-terminal";
import { SessionContinuationDialog } from "./session-continuation-dialog";
import { TreeNavigationDialog } from "./tree-navigation-dialog";
import { SemanticReviewView } from "./semantic-review-view";
import { UiHintMode } from "./ui/ui-hint-mode";

export const AppOverlayHost = observer(function AppOverlayHost({
  workspaceMode,
  fullscreen,
}: {
  workspaceMode: boolean;
  fullscreen: ReturnType<typeof useAppFullscreenResponse>;
}) {
  const root = useStore(RootStore);
  const workbench = root.projectWorkbenchStore;
  const terminal = root.terminalStore;
  const session = workbench.activeSession;
  const { currentChatSession, fullscreenPart, closeResponse } = fullscreen;
  const floatingTerminal = !terminal.docked ? (
    <QuakeTerminal
      store={terminal}
      retirement={root.workingDirectoryRetirementStore}
      phone={root.workspaceNavigatorStore.tabs}
    />
  ) : undefined;

  const review = root.semanticReviewStore.surface;
  const reviewOverlay = review && <SemanticReviewView key={review.id} state={review} />;

  // Workspace modes intentionally retain their existing smaller overlay set.
  if (workspaceMode) {
    // The native editor/browser view paints over the DOM; keep toasts inside the
    // conversation companion on the right, which stays DOM.
    const presentation = workbench.presentationStore;
    const companion = presentation.browserStore.visible
      ? presentation.browserStore
      : presentation.embeddedEditorStore;
    return (
      <>
        {root.extensionUiStore.request?.sessionId === "integration-plugins" && (
          <ExtensionRequestDialog />
        )}
        <AppNotifications
          maxWidth={companion.chatSidebarVisible ? companion.chatSidebarWidth - 32 : undefined}
        />
        {floatingTerminal}
        <FileLocationPreview store={workbench.presentationStore} />
        <MessageReferencePreview store={root.navigationStore.messageReferencePreview} />
        <AttachmentReferencePreview store={root.navigationStore.attachmentReferencePreview} />
        <SessionContinuationDialog store={workbench.sessionContinuationStore} />
        <TreeNavigationDialog store={workbench.commandPaneStore} />
        <FastTrackDialog />
        <UiHintMode store={root.uiHintModeStore} />
        {reviewOverlay}
      </>
    );
  }

  return (
    <>
      <FileLocationPreview store={workbench.presentationStore} />
      <MessageReferencePreview store={root.navigationStore.messageReferencePreview} />
      <AttachmentReferencePreview store={root.navigationStore.attachmentReferencePreview} />
      <SessionContinuationDialog store={workbench.sessionContinuationStore} />
      <TreeNavigationDialog store={workbench.commandPaneStore} />
      <FastTrackDialog />
      <ExtensionRequestDialog />
      <AppNotifications />
      {floatingTerminal}
      {fullscreenPart?.kind === "text" && fullscreenPart.role === "assistant" && (
        <FullscreenMessage
          title="Cake"
          text={readAnswerTags(fullscreenPart.text, fullscreenPart.status === "streaming").text}
          markdown
          streaming={fullscreenPart.status === "streaming"}
          partId={fullscreenPart.id}
          highlightAnchors={currentChatSession?.conversationSessionStore.chatStore.annotations.filter(
            (annotation) => annotation.messageId === fullscreenPart.id,
          )}
          onOpenSourceLocation={
            root.appShellStore.surface === "workbench" && session
              ? projectTranscriptBehaviorFor(root, session).openSourceLocation
              : undefined
          }
          onClose={closeResponse}
        />
      )}
      <UiHintMode store={root.uiHintModeStore} />
      <AgentAvailabilityNotice />
      {reviewOverlay}
    </>
  );
});
