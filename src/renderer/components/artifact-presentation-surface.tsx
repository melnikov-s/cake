import { useContext, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ArtifactRecord } from "../../contracts/artifacts/artifact-contract";
import type { ArtifactWindowState } from "../../contracts/artifacts/artifact-window";
import { RootStore } from "../stores/RootStore";
import { projectTranscriptBehaviorFor } from "../lib/project-transcript-behavior";
import { cakeChatTranscriptBehaviorFor } from "../lib/cake-chat-transcript-behavior";
import { InlineArtifactContext } from "./inline-artifact-context";
import { ArtifactPresentationChatContext } from "./artifact-presentation-chat-context";
import { FullscreenSurface, type FullscreenNavigation } from "./fullscreen-surface";
import { OpenArtifactWindowButton } from "./open-artifact-window-button";
import { ArtifactAttachmentMenu } from "./artifact-attachment-menu";
import { WorkspacePanelToggle } from "./ui/workspace-panel-toggle";
import { Chat } from "./chat";
import { SideChatLayout } from "./side-chat-layout";
import { NestedChat } from "./nested-chat";
import { ProjectComposerHeader } from "./project-composer-header";
import { CakeChatComposerHeader } from "./cake-chat-composer-header";
import { BlockingInterviews } from "./blocking-interviews";
import {
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
} from "../../contracts/artifacts/artifact-lineage";

/** Fullscreen artifact with the owning conversation's existing ChatStore, not a new discussion. */
export const ArtifactPresentationSurface = observer(function ArtifactPresentationSurface({
  record,
  sessionId,
  openedFrom,
  windowState,
  fromWidgetsTab = false,
  toolbarRef,
  navigation,
  children,
  onClose,
}: {
  record: Pick<ArtifactRecord, "artifact">;
  sessionId?: string;
  openedFrom: string | null | undefined;
  windowState?: ArtifactWindowState;
  /** The Widgets tab keeps its selection, so the chat opens without the tabs that would change it. */
  fromWidgetsTab?: boolean;
  /** Receives the place for the widget's own buttons. */
  toolbarRef?: Ref<HTMLDivElement>;
  navigation?: FullscreenNavigation;
  children: ReactNode;
  onClose(): void;
}) {
  const root = useStore(RootStore);
  const inline = useContext(InlineArtifactContext);
  // ChatStore IDs can be display-only (for example private workers). Only a
  // canonical conversation identity can scope artifact access and input context.
  const ownerId = inline ? inline.behavior?.messageReferenceSessionId : sessionId;
  const store = root.artifactPresentationStore;
  const surfaceId = useRef(crypto.randomUUID()).current;
  const artifact = record.artifact;
  const project = ownerId ? root.sessionRegistry.findSession(ownerId) : undefined;
  const cakeChat = ownerId ? root.cakeChatCollectionStore.registry.find(ownerId) : undefined;
  const session = project ?? cakeChat;
  const behavior =
    (ownerId ? inline?.behavior : undefined) ??
    (project
      ? projectTranscriptBehaviorFor(root, project)
      : cakeChat
        ? cakeChatTranscriptBehaviorFor(root, cakeChat)
        : undefined);
  const chat =
    (ownerId ? inline?.behavior?.store : undefined) ?? session?.conversationSessionStore.chatStore;
  const conversationTitle =
    (ownerId ? root.sessionCatalogStore.find(ownerId)?.title : undefined) ??
    root.cakeChatCollectionStore.summaries.find((summary) => summary.sessionId === ownerId)
      ?.title ??
    "Conversation";
  const activeSessionId = root.appShellStore.activeConversation?.sessionId;
  const originSessionId = useRef(activeSessionId).current;

  useLayoutEffect(() => {
    if (ownerId)
      store.show(surfaceId, {
        sessionId: ownerId,
        artifactId: artifact.id,
        revision: artifact.revision,
      });
    else store.close(surfaceId);
  }, [store, surfaceId, ownerId, artifact.id, artifact.revision]);
  useLayoutEffect(() => () => store.close(surfaceId), [store, surfaceId]);
  useLayoutEffect(() => {
    const viewing = root.artifactViewingStore;
    viewing.show(surfaceId, {
      lineageId: decodeArtifactLineageId(artifact.id),
      revision: decodeArtifactRevisionNumber(artifact.revision),
      surface: "fullscreen",
    });
    return () => viewing.hide(surfaceId);
  }, [root, surfaceId, artifact.id, artifact.revision]);
  useLayoutEffect(() => {
    if (activeSessionId !== originSessionId) onClose();
  }, [activeSessionId, originSessionId, onClose]);

  const conversation =
    chat && behavior ? (
      <Chat
        className="h-full"
        store={chat}
        transcriptBehavior={behavior}
        composerHeader={
          project ? (
            <ProjectComposerHeader session={project} />
          ) : cakeChat ? (
            <CakeChatComposerHeader session={cakeChat} />
          ) : undefined
        }
        composerContent={
          session ? (
            <BlockingInterviews
              interviews={session.conversationSessionStore.interviewStore.interviews}
              parts={session.model.uiParts}
              inlineWidgets={root.inlineWidgetStore}
            />
          ) : undefined
        }
      />
    ) : null;

  return (
    <FullscreenSurface
      mode={artifact.kind === "widget" || artifact.kind === "html" ? "canvas" : "reader"}
      eyebrow="Artifact"
      navigation={navigation}
      title={artifact.title ?? artifact.id}
      onClose={onClose}
      toolbar={
        <>
          {toolbarRef && (
            <div
              ref={toolbarRef}
              // A phone has no room for these beside Cake's own controls.
              className="flex min-w-0 items-center phone:order-last phone:h-11 phone:w-full phone:justify-end phone:empty:hidden"
            />
          )}
          <ArtifactAttachmentMenu
            artifact={artifact}
            sessionId={ownerId ?? openedFrom ?? artifact.sessionId}
          />
          <OpenArtifactWindowButton
            artifact={artifact}
            sessionId={inline ? ownerId : (openedFrom ?? undefined)}
            state={windowState}
            onOpened={onClose}
          />
          {chat && (
            <WorkspacePanelToggle
              panel="chat"
              visible={store.chatVisible}
              onToggle={() => {
                // "Open chat" shows the chat, not whichever companion tab was last used.
                if (!store.chatVisible && !fromWidgetsTab)
                  root.workspaceNavigatorStore.selectCompanionChat();
                store.toggleChat();
              }}
            />
          )}
        </>
      }
      chatSidebar={{
        chatSidebarVisible: Boolean(chat && store.chatVisible),
        chatSidebarWidth: store.chatWidth,
        dedicatedChatSidebar: fromWidgetsTab
          ? { label: "Conversation", minWorkspaceWidth: 240 }
          : undefined,
        onChatSidebarWidthChange: (width) => store.setChatWidth(width),
        chatSidebar: (
          <ArtifactPresentationChatContext value={artifact.id}>
            <header className="flex h-10 shrink-0 items-center border-b border-border/65 bg-sidebar/30 px-4">
              <strong className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                {conversationTitle}
              </strong>
            </header>
            <div className="min-h-0 flex-1">
              {session && behavior ? (
                <SideChatLayout
                  store={session.conversationSessionStore.sideChatStore}
                  hideArtifact
                  renderChat={(nested, composerHeader) => (
                    <NestedChat
                      store={nested}
                      composerHeader={composerHeader}
                      parentBehavior={behavior}
                    />
                  )}
                >
                  {conversation}
                </SideChatLayout>
              ) : (
                conversation
              )}
            </div>
          </ArtifactPresentationChatContext>
        ),
      }}
    >
      {children}
    </FullscreenSurface>
  );
});
