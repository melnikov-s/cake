import { observer, useStore } from "r-state-tree/react";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import { RootStore } from "../stores/RootStore";
import { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { Button } from "./ui/button";
import { BrowserIcon, ChatIcon, VsCodeIcon } from "./ui/icons";

const modeButtonClassName =
  "h-6 gap-1.5 rounded-[6px] px-2 text-xs font-medium text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[inset_0_1px_0_var(--surface-rim),0_1px_2px_rgb(0_0_0/0.12)] aria-pressed:hover:bg-card focus-visible:outline-foreground/60 focus-visible:-outline-offset-2 max-[960px]:w-8 max-[960px]:px-0";

const modeLabelClassName = "max-[960px]:hidden";

/** Whether the shown conversation has files that VS Code can open here. */
export function codeAvailable(root: RootStore) {
  const session = root.workspaceSession;
  if (!session || !root.projectWorkbenchStore.presentationStore.editorAvailable) return false;
  if (session instanceof CakeChatSessionStore) return Boolean(root.workspaceProjectPath);
  return (
    !session.isForkPreview &&
    !root.sessionCatalogStore.find(session.sessionId)?.resolved &&
    !session.remoteWorkspace
  );
}

/** The window's Chat, Code and Browser tabs, for the conversation that it shows. */
export const WorkspaceModeControls = observer(function WorkspaceModeControls({
  mode: shownMode,
}: {
  mode: ProjectSessionPresentationMode;
}) {
  const root = useStore(RootStore);
  const session = root.workspaceSession;
  if (!session) return null;
  const permanentChat = session instanceof CakeChatSessionStore;
  if (
    !permanentChat &&
    (session.isForkPreview || root.sessionCatalogStore.find(session.sessionId)?.resolved)
  )
    return null;
  const presentation = root.projectWorkbenchStore.presentationStore;
  // The merge queue covers Project Chat with none of these.
  const mode =
    permanentChat && root.mergeQueueStore.shownProject !== undefined ? undefined : shownMode;
  const ideAvailable = codeAvailable(root);
  const browserAvailable = !root.props.browserHost;
  if (!ideAvailable && !browserAvailable) return null;
  return (
    <div
      role="group"
      aria-label="Conversation workspace"
      // Code and Browser need a desktop, so a phone has nothing to switch.
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5 select-none phone:hidden"
    >
      <Button
        variant="ghost"
        size="sm"
        iconSize="inline"
        data-tooltip="Main"
        aria-label="Main"
        className={modeButtonClassName}
        aria-pressed={mode === "normal"}
        onClick={() => void presentation.backToAgent()}
      >
        <ChatIcon />
        <span className={modeLabelClassName}>Chat</span>
      </Button>
      {ideAvailable && (
        <Button
          variant="ghost"
          size="sm"
          iconSize="inline"
          data-tooltip="VS Code"
          aria-label="VS Code"
          aria-pressed={mode === "vscode"}
          className={modeButtonClassName}
          onClick={() => void presentation.openIde()}
        >
          <VsCodeIcon />
          <span className={modeLabelClassName}>Code</span>
        </Button>
      )}
      {browserAvailable && (
        <Button
          variant="ghost"
          size="sm"
          iconSize="inline"
          data-tooltip="Browser"
          aria-label="Browser"
          className={modeButtonClassName}
          aria-pressed={mode === "browser"}
          onClick={() => void presentation.openBrowser()}
        >
          <BrowserIcon />
          <span className={modeLabelClassName}>Browser</span>
        </Button>
      )}
    </div>
  );
});
