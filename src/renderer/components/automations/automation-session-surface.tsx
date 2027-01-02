import { observer, StoreProvider, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { Chat } from "../chat";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { LoadingState } from "../ui/loading-state";
import { AutomationRunTitle, AutomationTitleRow } from "./automation-breadcrumb";
import { AutomationOutcomeStatus } from "./automation-status";

export const AutomationSessionSurface = observer(function AutomationSessionSurface() {
  const root = useStore(RootStore);
  const session = root.automationSessionsStore.selectedSession;
  if (!session)
    return (
      <div className="p-8">
        <LoadingState label="Opening automation run" />
      </div>
    );
  const summary = root.props.projection.automations.unresolvedSessions.find(
    (item) => item.sessionId === session.sessionId,
  );
  const lastRun = root.automationsStore.catalog.automations.find(
    ({ id }) => id === session.identity.automationId,
  )?.lastRun;
  const busy = summary?.running || session.model.streaming;
  return (
    <StoreProvider store={session}>
      <div className="flex h-full min-h-0 flex-col" data-slot="automation-session">
        <AutomationTitleRow>
          <AutomationRunTitle />
        </AutomationTitleRow>
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/65 px-4 py-2 text-xs">
          <AutomationOutcomeStatus
            outcome={
              busy
                ? "running"
                : summary?.keptForReviewAt
                  ? "review"
                  : session.resolved
                    ? "resolved"
                    : lastRun?.runId === session.identity.runId
                      ? lastRun.outcome
                      : "finished"
            }
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void root.navigationStore.openAutomation(session.identity.automationId)
              }
            >
              Open automation
            </Button>
            {!busy && (
              <Button
                size="sm"
                variant="ghost"
                disabled={session.lifecyclePending}
                onClick={() => void session.setResolved(!session.resolved)}
              >
                {session.resolved ? "Unresolve" : "Resolve"}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void session.setUnread(!summary?.unread)}
            >
              {summary?.unread ? "Mark read" : "Mark unread"}
            </Button>
          </div>
        </header>
        {session.error && (
          <Callout variant="error" role="alert" className="mx-8 mt-4">
            {session.error}
          </Callout>
        )}
        <div className="min-h-0 flex-1">
          <Chat
            store={session.conversationSessionStore.chatStore}
            composerFocusEnabled={!session.resolved}
            transcriptTransition={{ ready: Boolean(session.model.sessionFile) }}
            transcriptBehavior={
              session.identity.reportOnly
                ? { plainText: true }
                : {
                    workspacePath: session.identity.workingDirectory,
                    messageReferenceSessionId: session.sessionId,
                    inlineWidgets: root.inlineWidgetStore,
                    inlineArtifactPreviews: root.inlineArtifactPreviewStore,
                  }
            }
          />
        </div>
      </div>
    </StoreProvider>
  );
});
