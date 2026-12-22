import { useEffect } from "react";
import { observer, useStore } from "r-state-tree/react";
import { WorktreePill } from "@/components/worktree-pill";
import { SavedDraftRecovery } from "@/components/saved-draft-recovery";
import { ExtensionCompanionSlot } from "@/components/extension-companion-slot";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { ConversationActivity } from "./conversation-activity";
import { DefaultModelNotice } from "./default-model-notice";
import { ReadOnlyIntegrationNotice } from "./read-only-integration-notice";
import { StatusStrip } from "./ui/status-strip";
import { sessionStatusLabel } from "../lib/session-status";

export const ProjectComposerHeader = observer(function ProjectComposerHeader({
  session,
  recoverSavedDraft = false,
}: {
  session: ProjectSessionStore;
  recoverSavedDraft?: boolean;
}) {
  const root = useStore(RootStore);
  const pendingSessions = root.sessionRegistry.pendingSessions;
  const extensionUi = root.extensionUiStore;
  const sessionIsTemporary = pendingSessions.isTemporary(session.sessionId);
  const sessionIsDraft = pendingSessions.isDraft(session.sessionId);
  const configuration = session.conversationSessionStore.configurationStore;
  const remote = session.remoteWorkspace;
  // The cloud badge names the integration; descriptors alone are read, never a model catalog.
  useEffect(() => {
    if (remote && !configuration.catalog.integrations.loaded)
      void configuration.catalog.integrations.load();
  }, [remote, configuration]);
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
  const worktreeConfigurationMode = sessionIsDraft
    ? session.conversationSessionStore.composerStore.pendingSessionDraftStore.editing
      ? "edit-draft"
      : "activate-draft"
    : sessionIsTemporary
      ? "new-session"
      : undefined;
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
      {recoverSavedDraft &&
        pendingSessions.savedRecord(session.sessionId)?.status === "activating" && (
          <SavedDraftRecovery
            disabled={root.desktopConnection?.connected === false}
            recover={() =>
              void pendingSessions.recoverUncertain(session.sessionId).catch((error: unknown) =>
                root.toastStore.show({
                  tone: "error",
                  title: "Could not recover saved Draft",
                  message: error instanceof Error ? error.message : String(error),
                }),
              )
            }
          />
        )}
      <DefaultModelNotice session={session} />
      <ReadOnlyIntegrationNotice session={session} />
      <WorktreePill
        header={
          <ConversationActivity
            placement="strip"
            sessionId={session.sessionId}
            subagents={session.subagentActivityStore}
            sideChat={session.conversationSessionStore.sideChatStore}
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
        configurationMode={worktreeConfigurationMode}
        cloudWorkspace={remote ? configuration.integrationName : undefined}
        onConfigured={() =>
          session.conversationSessionStore.composerStore.draftStore.requestFocus()
        }
      />
    </>
  );
});
