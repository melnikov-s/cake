import { useContext, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { ConversationBreadcrumb } from "./conversation-breadcrumb";
import { WorkspaceChromeContext } from "./ui/workspace-header";

/** Float the displayed session or private subagent identity below its composer. */
export const ConversationIdentityDock = observer(function ConversationIdentityDock({
  sessionId,
  subagentHandleId,
  children,
}: {
  sessionId?: string;
  subagentHandleId?: string;
  children: ReactNode;
}) {
  const root = useStore(RootStore);
  const active = root.appShellStore.activeConversation;
  const projectIdentityInTitleBar = useContext(WorkspaceChromeContext)?.projectIdentityInTitleBar;
  // A worker opened from a nested discussion names that owner, not the active primary
  // session. In project chat chrome, its lineage belongs to this dock instead of the pane header.
  const worker =
    projectIdentityInTitleBar && subagentHandleId
      ? root.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget
      : undefined;
  const displayedWorker =
    worker?.kind === "subagent" &&
    worker.sessionId === sessionId &&
    worker.handleId === subagentHandleId;
  if (
    !sessionId ||
    !active ||
    (active.kind !== "project-session" && !(subagentHandleId && active.kind === "cake-chat")) ||
    (active.sessionId !== sessionId && !displayedWorker) ||
    !root.settingsStore.appearance.conversationIdentityEnabled
  )
    return children;
  return (
    <div
      data-slot="conversation-identity-layout"
      className="relative h-full min-h-0 min-w-0 bg-background"
    >
      <div className="h-full min-h-0 min-w-0 [&_[data-slot=composer-dock]]:pb-14">{children}</div>
      <div
        data-slot="conversation-identity-positioner"
        className="pointer-events-none absolute inset-x-0 bottom-2 z-20 flex min-w-0 justify-center px-4"
      >
        <div
          data-slot="conversation-identity-tab"
          className="pointer-events-auto h-7 min-w-0 max-w-xl rounded-lg border border-border/65 bg-popover/95 px-2 shadow-sm backdrop-blur-md"
        >
          <ConversationBreadcrumb
            sessionId={sessionId}
            subagentHandleId={subagentHandleId}
            owningProjectPath={displayedWorker ? root.workspaceProjectPath : undefined}
            ariaLabel="Conversation identity"
            includeChatTitle
          />
        </div>
      </div>
    </div>
  );
});
