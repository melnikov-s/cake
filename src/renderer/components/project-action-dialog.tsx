import { Callout } from "./ui/callout";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { LoadingState } from "./ui/loading-state";

export type ProjectAction = "remove-project" | "delete-resolved-worktrees";

export function ProjectActionDialog({
  action,
  projectName,
  sessionCount,
  resolvedWorktreeCount,
  busy,
  error,
  onCancel,
  onRemove,
  onDeleteResolvedWorktrees,
}: {
  action: ProjectAction;
  projectName: string;
  sessionCount: number;
  resolvedWorktreeCount: number;
  busy: boolean;
  error?: string;
  onCancel(): void;
  onRemove(deleteSessions: boolean): void;
  onDeleteResolvedWorktrees(): void;
}) {
  const removing = action === "remove-project";
  const titleId = "project-action-title";
  const descriptionId = "project-action-description";
  const progressLabel = removing ? "Removing project" : "Deleting worktrees";

  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClose={() => {
        if (!busy) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle id={titleId}>
            {removing ? `Remove ${projectName}?` : "Delete resolved worktrees?"}
          </DialogTitle>
          <DialogDescription id={descriptionId}>
            {removing
              ? `Removing this project hides it and its ${sessionCount} session${sessionCount === 1 ? "" : "s"} from Cake. Adding the folder again restores them. You can instead permanently delete every session now.`
              : `Cake will check ${resolvedWorktreeCount} worktree${resolvedWorktreeCount === 1 ? "" : "s"} for safe removal and report any it keeps. Sessions stay in project history.`}
          </DialogDescription>
        </DialogHeader>
        {error && <Callout variant="error">{error}</Callout>}
        <DialogFooter className="flex-wrap">
          {busy && <LoadingState label={progressLabel} variant="Dots" />}
          <Button variant="outline" size="sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          {removing ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => onRemove(false)}>
                Remove only
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => onRemove(true)}
              >
                Remove and delete sessions
              </Button>
            </>
          ) : (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={onDeleteResolvedWorktrees}
            >
              Delete worktrees
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
}
