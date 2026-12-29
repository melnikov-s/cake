import { type ComponentProps, type ReactNode, useEffect } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "../lib/utils";
import type { ChatTranscriptBehavior } from "./chat-message";
import type { ChatStore } from "../stores/ChatStore";
import type { EmbeddedEditorStore } from "../stores/EmbeddedEditorStore";
import type { ReviewsStore } from "../stores/ReviewsStore";
import type { SideChatStore } from "../stores/SideChatStore";
import { Button } from "./ui/button";
import { Chat } from "./chat";
import { EditorSelectionPills } from "./editor-selection-pills";
import type { EditorSelectionsStore } from "../stores/EditorSelectionsStore";
import { EmbeddedEditorPane } from "./embedded-editor";
import { SideChatLayout } from "./side-chat-layout";
import { NestedChat } from "./nested-chat";
import { WorkspaceChatLayout } from "./workspace-chat-layout";
import { useChatTitle } from "./conversation-title";
import { ChatActionsContext, WorkspaceHeader } from "./ui/workspace-header";
import { SidePanel } from "./ui/side-panel";
import { IconButton } from "./ui/icon-button";
import { ReloadIcon } from "./ui/icons";
import { SessionChangesPanel } from "./session-changes-panel";

function anchorTitle(anchor: NonNullable<ReviewsStore["draftAnchor"]>) {
  const start = anchor.start.newLine ?? anchor.start.oldLine;
  const end = anchor.end.newLine ?? anchor.end.oldLine;
  if (!start) return anchor.path;
  return end && end !== start ? `${anchor.path}, L${start}–${end}` : `${anchor.path}, L${start}`;
}

export const IdeWorkspace = observer(function IdeWorkspace({
  editor,
  selections,
  reviews,
  projectChat,
  chatShown = true,
  sideChat,
  headerLeading,
  headerActions,
  conversationHeader,
  projectComposerHeader,
  widgets,
  projectComposerContent,
  projectComposerLeadingAccessory,
  sessionTitle,
  terminalDock,
  onHeaderMenu,
  transcriptBehavior,
}: {
  editor: EmbeddedEditorStore;
  selections: EditorSelectionsStore;
  reviews: ReviewsStore;
  projectChat: ChatStore;
  /** The companion shows the conversation, and so its title. */
  chatShown?: boolean;
  sideChat: SideChatStore;
  headerLeading?: ReactNode;
  /** The conversation's buttons, for the row that names it. */
  headerActions?: ReactNode;
  conversationHeader?: ReactNode;
  projectComposerHeader?: ReactNode;
  widgets?: ComponentProps<typeof Chat>["widgets"];
  projectComposerContent?: ReactNode;
  projectComposerLeadingAccessory?: ComponentProps<typeof Chat>["composerLeadingAccessory"];
  sessionTitle: string;
  terminalDock?: ReactNode;
  onHeaderMenu?(bottom: number): void;
  transcriptBehavior: ChatTranscriptBehavior;
}) {
  const chatTitle = useChatTitle();
  // Mark native title-bar visibility for inspection; all modes share its geometry.
  const vsCodeTitleBar = editor.nativeViewBounds.visible;
  useEffect(() => {
    if (!vsCodeTitleBar) return;
    document.documentElement.dataset.titleBar = "vscode";
    return () => {
      delete document.documentElement.dataset.titleBar;
    };
  }, [vsCodeTitleBar]);
  const changes = sideChat.target?.changes;
  // The companion chat's own row names the conversation and has its buttons.
  const chatHasHeader = Boolean(chatTitle) && chatShown && !changes;
  const draftAnchor = reviews.draftAnchor;
  const activeThread = reviews.activeThreadId
    ? reviews.threads.find(
        (thread) => thread.id === reviews.activeThreadId && thread.anchor.view === "file",
      )
    : undefined;
  const contextualAnchor = draftAnchor ?? activeThread?.anchor;
  const contextualChat = draftAnchor
    ? reviews.draftChatStore
    : activeThread
      ? reviews.chatStore(activeThread.id)
      : undefined;
  const closeContext = () => {
    if (draftAnchor) reviews.cancelDraft();
    reviews.clearActiveThread();
  };

  const conversation = (
    <SideChatLayout
      store={sideChat}
      renderChat={(sideChatStore, composerHeader, main) => (
        <NestedChat
          store={sideChatStore}
          header={main && chatTitle}
          composerHeader={composerHeader}
          parentBehavior={transcriptBehavior}
        />
      )}
    >
      {contextualChat ? (
        <NestedChat
          store={contextualChat}
          header={chatTitle}
          parentBehavior={transcriptBehavior}
          compact={false}
        />
      ) : (
        <Chat
          className="h-full"
          widgets={widgets}
          store={projectChat}
          header={chatTitle}
          transcriptBehavior={transcriptBehavior}
          composerHeader={
            <>
              {selections.selections.length > 0 && (
                <div className="px-4 pb-2">
                  <EditorSelectionPills store={selections} />
                </div>
              )}
              {projectComposerHeader}
            </>
          }
          composerContent={projectComposerContent}
          composerLeadingAccessory={projectComposerLeadingAccessory}
        />
      )}
    </SideChatLayout>
  );

  const header = (
    <header
      className={cn(
        "flex shrink-0 select-none items-center justify-between gap-3 border-b border-border/65 bg-sidebar/30 px-4 [-webkit-app-region:drag]",
        contextualAnchor ? "min-h-title-bar flex-wrap py-2" : "box-content h-title-bar",
      )}
    >
      <div className={cn("min-w-0 flex-1", contextualAnchor && "basis-48")}>
        <strong className="block truncate text-xs font-semibold text-foreground">
          {contextualAnchor ? "Chat about selection" : sessionTitle}
        </strong>
        {contextualAnchor ? (
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {anchorTitle(contextualAnchor)}
          </p>
        ) : null}
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]",
          contextualAnchor && "max-w-full flex-wrap",
        )}
      >
        {contextualAnchor ? (
          <Button variant="ghost" size="sm" onClick={closeContext}>
            Conversation
          </Button>
        ) : null}
      </div>
    </header>
  );

  return (
    <WorkspaceChatLayout
      workspace={
        <div className="flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1">
            <EmbeddedEditorPane store={editor} />
          </div>
        </div>
      }
      workspaceHeader={
        <WorkspaceHeader title={headerLeading} hidden={chatHasHeader}>
          {headerActions}
        </WorkspaceHeader>
      }
      workspaceLabel="VS Code workspace"
      chatSidebarVisible={editor.chatSidebarVisible}
      chatSidebarReplacement={
        changes ? (
          <SidePanel
            title="Changes"
            onClose={() => changes.close()}
            headerActions={
              <IconButton
                tooltip="Refresh changes"
                disabled={changes.loading}
                onClick={() => void changes.refresh()}
              >
                <ReloadIcon />
              </IconButton>
            }
          >
            <SessionChangesPanel store={changes} />
          </SidePanel>
        ) : undefined
      }
      chatSidebarWidth={editor.chatSidebarWidth}
      onChatSidebarWidthChange={(width) => editor.setChatSidebarWidth(width)}
      terminalDock={terminalDock}
      onHeaderMenu={onHeaderMenu}
      chatSidebar={
        <ChatActionsContext value={chatHasHeader ? headerActions : undefined}>
          {(contextualAnchor || !chatTitle) && header}
          {!contextualAnchor && conversationHeader}
          <div className="min-h-0 flex-1">{conversation}</div>
        </ChatActionsContext>
      }
    />
  );
});
