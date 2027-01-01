import { observer, useStore } from "r-state-tree/react";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { ChatHeader } from "./chat-header";
import { useChatTitle } from "./conversation-title";
import { ConversationBreadcrumb } from "./conversation-breadcrumb";
import { IntegrationUnavailablePane } from "./integration-unavailable-pane";
import { ChatLoading } from "@/components/chat-loading";
import { ErrorNotice } from "@/components/error-notice";
import { FocusedConversationLayout } from "@/components/focused-conversation-layout";
import { BackgroundJobRows } from "@/components/background-job-rows";
import { BlockingInterviews } from "@/components/blocking-interviews";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { projectTranscriptBehaviorFor } from "../lib/project-transcript-behavior";
import { projectComposerAccessory } from "./project-composer-accessory";
import { ProjectComposerHeader } from "./project-composer-header";
import { MergeQueueView } from "./merge-queue/merge-queue-view";
import { ProjectPaneHeader } from "./project-pane-header";
import { SessionForkStatus } from "./session-fork-status";
import { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { CakeChatPaneHeader } from "./cake-chat-pane-header";
import { ProjectTodoSelectionBar } from "./project-todo-selection-bar";
import { chatWidgetsFor } from "../lib/chat-widgets";
import { cakeChatPropsFor } from "../lib/cake-chat-props";

export const ProjectConversationSurface = observer(function ProjectConversationSurface() {
  const root = useStore(RootStore);
  const chatTitle = useChatTitle();
  const mergeQueueProject = root.mergeQueueStore.shownProject;
  const store = root.projectWorkbenchStore;
  const projectOpen = store.projectOpenStore;
  const settings = root.settingsStore;
  const projectChatProps = (paneSession: ProjectSessionStore) => {
    const temporary = store.sessionRegistry.pendingSessions.isTemporary(paneSession.sessionId);
    // The chat itself shows why its messages could not be loaded.
    const paneError =
      store.contextError(paneSession.sessionId) ??
      (paneSession.workspacePath === projectOpen.projectPath && projectOpen.error
        ? { message: projectOpen.error, details: projectOpen.errorDetails }
        : undefined);
    const unreadable = paneSession.model.observationError !== undefined;
    // This chat's messages fade out while another session opens in its place.
    const opensAnother =
      store.openingSession !== undefined &&
      store.openingSession.sessionId !== paneSession.sessionId;
    const errorMessage =
      paneError?.message ??
      paneSession.conversationSessionStore.composerStore.error ??
      paneSession.conversationSessionStore.configurationStore.error ??
      paneSession.conversationSessionStore.interviewStore.error?.error;
    const errorDetails = paneError
      ? paneError.details
      : (paneSession.conversationSessionStore.composerStore.errorDetails ??
        paneSession.conversationSessionStore.configurationStore.errorDetails ??
        paneSession.conversationSessionStore.interviewStore.error?.errorDetails);
    const resolved = root.sessionCatalogStore.find(paneSession.sessionId)?.resolved;
    return {
      widgets: paneSession.isForkPreview
        ? undefined
        : chatWidgetsFor(root, { sessionId: paneSession.sessionId, kind: "project-session" }),
      transcriptTransition: {
        contentKey: paneSession.transcriptContinuityKey ?? paneSession.sessionId,
        requestedKey:
          store.openingSession?.sourceSessionId === paneSession.sessionId
            ? store.openingSession.sessionId
            : undefined,
        ready: paneSession.hydrated || temporary || Boolean(paneError) || unreadable,
      },
      messagesLoading:
        opensAnother ||
        (paneSession.conversationSessionStore.messagesLoading &&
          !paneSession.replacesForkPreview &&
          !paneError &&
          !store.integrationUnavailable(paneSession.sessionId)),
      transcriptBehavior: projectTranscriptBehaviorFor(root, paneSession),
      empty: paneSession.hydrated ? (
        <div className="grid min-h-[calc(100vh-360px)] place-items-center content-center p-8 text-center">
          <h1 className="font-display text-xl font-semibold tracking-tight">
            What should we build in{" "}
            <em>{root.projectCatalogStore.nameForPath(paneSession.workspacePath)}</em>?
          </h1>
          <p className="mt-3 max-w-[420px] text-sm leading-relaxed text-muted-foreground">
            Describe a task, ask a question, or choose another session from the sidebar.
          </p>
        </div>
      ) : paneError ? (
        <ErrorNotice
          title="Could not open session"
          message={paneError.message}
          details={paneError.details}
          onRetry={() => void root.navigationStore.openSession(paneSession.sessionId)}
        />
      ) : paneSession.replacesForkPreview && !unreadable ? (
        <ChatLoading onRetry={() => paneSession.conversationSessionStore.retryOpening()} />
      ) : null,
      error:
        errorMessage && (paneSession.hydrated || !paneError)
          ? { message: errorMessage, details: errorDetails }
          : undefined,
      footer: <BackgroundJobRows store={paneSession.backgroundJobsStore} />,
      composerContent: resolved ? undefined : (
        <BlockingInterviews
          interviews={paneSession.conversationSessionStore.interviewStore.interviews}
          parts={paneSession.canonicalParts}
          inlineWidgets={root.inlineWidgetStore}
        />
      ),
      composerLeadingAccessory:
        resolved && !paneSession.isForkPreview && settings.appearance.sessionAvatarsEnabled
          ? projectComposerAccessory(paneSession.sessionId)
          : undefined,
      composerHeader: paneSession.isForkPreview ? (
        <SessionForkStatus store={store.sessionContinuationStore} />
      ) : (
        <ProjectComposerHeader session={paneSession} />
      ),
    };
  };

  return (
    <FocusedConversationLayout
      store={root.sessionLayoutStore}
      findSession={(sessionId) =>
        root.cakeChatCollectionStore.registry.find(sessionId) ??
        store.sessionRegistry.findSession(sessionId)
      }
      chatProps={(session) =>
        session instanceof CakeChatSessionStore
          ? cakeChatPropsFor(root, session)
          : projectChatProps(session)
      }
      wrapPane={(session, conversation) =>
        session instanceof CakeChatSessionStore && mergeQueueProject !== undefined ? (
          <MergeQueueView projectPath={mergeQueueProject} header={chatTitle} />
        ) : session instanceof CakeChatSessionStore ? (
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            <ProjectTodoSelectionBar todos={session.todos} />
            <div className="min-h-0 flex-1">{conversation}</div>
          </div>
        ) : store.integrationUnavailable(session.sessionId) &&
          !store.readOnlyIntegration(session.sessionId) &&
          !session.conversationSessionStore.configurationStore.canSelectIntegration ? (
          <div className="relative h-full min-h-0 min-w-0">
            {chatTitle && <ChatHeader>{chatTitle}</ChatHeader>}
            <IntegrationUnavailablePane
              integrations={root.modelCatalogStore.integrations}
              integration={root.sessionCatalogStore.find(session.sessionId)?.integration}
              onOpenIntegrations={() => {
                settings.selectPage("integrations");
                root.navigationStore.showSettings();
              }}
            />
          </div>
        ) : (
          conversation
        )
      }
      title={(sessionId) =>
        root.conversationNavigatorStore.lineageFor(sessionId).at(-1)?.title ??
        store.sessionRegistry.forkPreviewTitle(sessionId) ??
        root.sessionCatalogStore.find(sessionId)?.title ??
        root.cakeChatCollectionStore.summaries.find((chat) => chat.sessionId === sessionId)
          ?.title ??
        "New chat"
      }
      renderTitle={(sessionId) => <ConversationBreadcrumb sessionId={sessionId} />}
      renderHeader={(session) =>
        session instanceof CakeChatSessionStore ? (
          <CakeChatPaneHeader session={session} />
        ) : (
          <ProjectPaneHeader session={session} />
        )
      }
      onInteract={(sessionId, passive) =>
        root.appShellStore.recordConversationInteraction(
          {
            kind: isCakeChatSessionId(sessionId) ? "cake-chat" : "project-session",
            sessionId,
          },
          { passive },
        )
      }
    />
  );
});
