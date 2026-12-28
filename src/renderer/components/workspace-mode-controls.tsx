import { observer } from "r-state-tree/react";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { BrowserIcon, ChatIcon, TerminalIcon, VsCodeIcon } from "./ui/icons";
import { WorkspaceModeSlot } from "./ui/workspace-header";

const modeButtonClassName =
  "h-6 gap-1.5 rounded-[6px] px-2 text-xs font-medium text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[inset_0_1px_0_var(--surface-rim),0_1px_2px_rgb(0_0_0/0.12)] aria-pressed:hover:bg-card focus-visible:outline-foreground/60 focus-visible:-outline-offset-2 max-[960px]:w-8 max-[960px]:px-0";

const modeLabelClassName = "max-[960px]:hidden";

export const WorkspaceModeControls = observer(function WorkspaceModeControls({
  mode,
  terminalAvailable,
  terminalOpen,
  browserHost = false,
  ideAvailable = true,
  localWorkspace = true,
  onBackToAgent,
  onOpenBrowser,
  onOpenIde,
  onToggleTerminal,
}: {
  /** Undefined while something else than these covers the chat. */
  mode: ProjectSessionPresentationMode | undefined;
  terminalAvailable: boolean;
  terminalOpen: boolean;
  browserHost?: boolean;
  ideAvailable?: boolean;
  /** False for cloud/remote sessions: no local Terminal or VS Code. */
  localWorkspace?: boolean;
  onBackToAgent(): void;
  onOpenBrowser(): void;
  onOpenIde(): void;
  onToggleTerminal(): void;
}) {
  return (
    <div role="group" aria-label="Workspace tools" className="flex shrink-0 items-center gap-1">
      <WorkspaceModeSlot>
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
            title="Main"
            aria-label="Main"
            className={modeButtonClassName}
            aria-pressed={mode === "normal"}
            onClick={onBackToAgent}
          >
            <ChatIcon />
            <span className={modeLabelClassName}>Chat</span>
          </Button>
          {ideAvailable && localWorkspace && (
            <Button
              variant="ghost"
              size="sm"
              iconSize="inline"
              title="VS Code"
              aria-label="VS Code"
              aria-pressed={mode === "vscode"}
              className={modeButtonClassName}
              onClick={onOpenIde}
            >
              <VsCodeIcon />
              <span className={modeLabelClassName}>Code</span>
            </Button>
          )}
          {!browserHost && (
            <Button
              variant="ghost"
              size="sm"
              iconSize="inline"
              title="Browser"
              aria-label="Browser"
              className={modeButtonClassName}
              aria-pressed={mode === "browser"}
              onClick={onOpenBrowser}
            >
              <BrowserIcon />
              <span className={modeLabelClassName}>Browser</span>
            </Button>
          )}
        </div>
      </WorkspaceModeSlot>
      {localWorkspace && (
        <IconButton
          data-cake-hint-key="t"
          className="phone:hidden"
          tooltip="Terminal"
          hotkey="toggle-terminal"
          disabled={!terminalAvailable}
          aria-pressed={terminalOpen}
          onClick={onToggleTerminal}
        >
          <TerminalIcon />
        </IconButton>
      )}
    </div>
  );
});
