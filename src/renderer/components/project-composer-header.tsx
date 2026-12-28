import { observer, useStore } from "r-state-tree/react";
import { WorktreePill } from "@/components/worktree-pill";
import { ExtensionCompanionSlot } from "@/components/extension-companion-slot";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { useIntegrationIdentity } from "../lib/use-integration-identity";
import { ConversationActivity } from "./conversation-activity";
import { DefaultModelNotice } from "./default-model-notice";
import { ReadOnlyIntegrationNotice } from "./read-only-integration-notice";
import { StatusStrip } from "./ui/status-strip";
import { sessionStatusLabel } from "../lib/session-status";

export const ProjectComposerHeader = observer(function ProjectComposerHeader({
  session,
}: {
  session: ProjectSessionStore;
}) {
  const root = useStore(RootStore);
  const extensionUi = root.extensionUiStore;
  const configuration = session.conversationSessionStore.configurationStore;
  const remote = session.remoteWorkspace;
  // Descriptors alone are read, never a model catalog.
  const integration = useIntegrationIdentity(
    configuration.catalog.integrations,
    configuration.integration,
  );
  // Pi's own keys come from separately named extensions, so only integrations repeat themselves.
  const integrationNames =
    configuration.integration === "pi"
      ? []
      : [configuration.integration, configuration.integrationName];
  const statuses = session.model.extensionUi.statuses.map(({ key, text }) => ({
    id: key,
    label: sessionStatusLabel(key, integrationNames),
    text,
  }));
  return (
    <>
      <ExtensionCompanionSlot
        companions={session.model.extensionUi.companions}
        slot="composer.above"
        onAction={(companionId, action, value) =>
          extensionUi.dispatchCompanionAction(
            { sessionId: session.sessionId, workingDirectory: session.workspacePath },
            companionId,
            action,
            value,
          )
        }
      />
      <DefaultModelNotice session={session} />
      <ReadOnlyIntegrationNotice session={session} />
      <WorktreePill
        header={
          <ConversationActivity
            placement="strip"
            sessionId={session.sessionId}
            subagents={session.subagentActivityStore}
            jobs={session.backgroundJobsStore}
            sideChat={session.conversationSessionStore.sideChatStore}
            chat={session.conversationSessionStore.chatStore}
          />
        }
        status={
          statuses.length > 0 ? <StatusStrip label="Session status" items={statuses} /> : undefined
        }
        creation={root.projectSessionCreationStore.worktrees}
        actions={session.worktreeStore}
        record={root.sessionCatalogStore.managedWorktree(session.workspacePath)}
        sessionId={session.sessionId}
        projectPath={root.sessionCatalogStore.projectPathFor(session.workspacePath)}
        landing={
          root.projectCatalogStore.find(
            root.sessionCatalogStore.projectPathFor(session.workspacePath),
          )?.settings.worktreeLanding
        }
        resolved={root.sessionCatalogStore.find(session.sessionId)?.resolved}
        isFamilyChild={
          root.sessionCatalogStore.find(session.sessionId)?.familyParentSessionId !== undefined &&
          root.sessionCatalogStore.find(session.sessionId)?.familyParentSessionId !==
            session.sessionId
        }
        configuring={
          !session.subject && root.sessionRegistry.pendingSessions.isTemporary(session.sessionId)
        }
        integration={integration}
        cloudWorkspace={remote ? configuration.integrationName : undefined}
        cloudWorkspaceUrl={root.sessionCatalogStore.webUrlOf(session.sessionId)}
        onConfigured={() =>
          session.conversationSessionStore.composerStore.draftStore.requestFocus()
        }
      />
    </>
  );
});
