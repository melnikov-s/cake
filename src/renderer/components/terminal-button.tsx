import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { TerminalIcon } from "./ui/icons";

/** Opens the terminal of the conversation's working directory. A phone has no room for one. */
export const TerminalButton = observer(function TerminalButton() {
  const terminal = useStore(RootStore).terminalStore;
  return (
    <IconButton
      data-cake-hint-key="t"
      // The same tone as the counted buttons it stands between.
      className="text-foreground phone:hidden"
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
