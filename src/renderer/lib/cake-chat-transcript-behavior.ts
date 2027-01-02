import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { editorLocationFromPath } from "../../contracts/editor/editor-location";
import type { RootStore } from "../stores/RootStore";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import type { ChatTranscriptBehavior } from "../components/chat-transcript";

/** One transcript policy across ordinary, Browser and VS Code presentations. */
export function cakeChatTranscriptBehaviorFor(
  root: RootStore,
  session: CakeChatSessionStore,
): ChatTranscriptBehavior {
  const projectPath = root.cakeChatCollectionStore.summaries.find(
    (chat) => chat.sessionId === session.sessionId,
  )?.projectPath;
  return {
    canReplyToMessage: isCakeChatSessionId(session.sessionId),
    workspacePath: projectPath,
    messageReferenceSessionId: session.sessionId,
    messageComments: session.messageCommentsStore,
    openSideChatThread: (threadId, sourceEntryId) => {
      session.openSideChat(threadId, sourceEntryId);
    },
    showSelectionContextMenu: (input) => root.showTranscriptSelectionContextMenu(input),
    subagents: session.subagentActivityStore,
    todos: session.todos,
    inlineWidgets: root.inlineWidgetStore,
    inlineArtifactPreviews: root.inlineArtifactPreviewStore,
    editorAvailable: root.projectWorkbenchStore.presentationStore.editorAvailable,
    openSourceLocation: (location, from) => {
      void root.projectWorkbenchStore.presentationStore.openFile(
        editorLocationFromPath(location),
        from,
      );
    },
  };
}
