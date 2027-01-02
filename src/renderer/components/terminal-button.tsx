import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { cn } from "../lib/utils";
import { TerminalIcon } from "./ui/icons";

/** Opens the terminal of the conversation's working directory. A phone on its side has no room for one. */
export const TerminalButton = observer(function TerminalButton() {
  const { terminalStore: terminal, workspaceNavigatorStore: navigator } = useStore(RootStore);
  return (
    <IconButton
      data-cake-hint-key="t"
      // The same tone as the counted buttons it stands between.
      className={cn("text-foreground", !navigator.tabs && "phone:hidden")}
      tooltip="Terminal"
      hotkey="toggle-terminal"
      disabled={!terminal.available}
      aria-pressed={terminal.open}
      onClick={() => void terminal.toggle()}
    >
      <TerminalIcon />
    </IconButton>
  );
});
