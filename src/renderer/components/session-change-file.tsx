import { Button } from "./ui/button";
import { FileIcon } from "./ui/icons";
import { ChangeStats } from "./ui/change-stats";
import type { ChangedFile } from "../../contracts/worktrees/worktree-changes";
import type { SessionChangesStore } from "../stores/SessionChangesStore";
import { describedTooltip } from "./ui/tooltip";

export function SessionChangeFile({
  file,
  store,
  committed = false,
}: {
  file: ChangedFile;
  store: SessionChangesStore;
  committed?: boolean;
}) {
  const content = (
    <>
      <span className="shrink-0 text-muted-foreground">
        <FileIcon />
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{file.path}</span>
      {file.deleted && <span className="font-mono text-xs text-destructive">D</span>}
      <ChangeStats additions={file.additions} deletions={file.deletions} />
    </>
  );
  // Only VS Code can show a file that is gone.
  if (!store.editorAvailable && !file.workingTreeExists)
    return (
      <div className="flex items-center gap-2 px-4 py-1.5 text-xs" data-tooltip={file.path}>
        {content}
      </div>
    );
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-auto w-full justify-start gap-2 rounded-none px-4 py-1.5 text-xs font-normal text-foreground"
      {...describedTooltip(
        store.editorAvailable ? `Open changes to ${file.path} in VS Code` : `Open ${file.path}`,
      )}
      onClick={() => void store.openFile(file, committed)}
    >
      {content}
    </Button>
  );
}
