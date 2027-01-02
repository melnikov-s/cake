import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { SessionToolsGroup } from "./session-tools-group";
import { SessionArtifactMenu } from "./session-artifact-menu";
import { SessionChangesToggle } from "./session-changes-toggle";
import { ConversationActivity } from "./conversation-activity";
import { ConversationTools } from "./conversation-tools";

export const ProjectPaneHeader = observer(function ProjectPaneHeader({
  session: paneSession,
}: {
  session: ProjectSessionStore;
}) {
  const root = useStore(RootStore);
  const resolved = root.sessionCatalogStore.find(paneSession.sessionId)?.resolved === true;
  const local = !resolved && !paneSession.remoteWorkspace;
  if (paneSession.isForkPreview) return null;
  return (
    <>
      {!paneSession.conversationSessionStore.chatStore.composerVisible && (
        <ConversationActivity
          sessionId={paneSession.sessionId}
          subagents={paneSession.subagentActivityStore}
          sideChat={paneSession.conversationSessionStore.sideChatStore}
        />
      )}
      {local && <SessionChangesToggle session={paneSession} />}
      <SessionToolsGroup>
        <SessionArtifactMenu session={paneSession} />
        <ConversationTools session={paneSession} />
      </SessionToolsGroup>
    </>
  );
});
